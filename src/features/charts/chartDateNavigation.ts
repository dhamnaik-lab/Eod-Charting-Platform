// The date buttons below a chart and "Go to date" (UX-10).
//
// An intraday chart holds its newest pages of bars and reads older ones when
// the view nears the oldest bar. To reach an older day the view is put there
// and the next page is waited for. A daily chart holds its whole history.

import { getAllowedFutureBars } from '@/engine/ScaleManager';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import type { ChartTimeframe, OHLCBar, Viewport } from '@/engine/types';
import type { ChartStoreState, ChartTabState } from '@/store/chartStoreTypes';

export type ChartDateRange = '1D' | '5D' | '1M' | '3M' | '6M' | '1Y' | '5Y' | 'All';

const RANGE_TITLES: Readonly<Record<ChartDateRange, string>> = {
  '1D': 'Show the newest trading day',
  '5D': 'Show the newest 5 trading days',
  '1M': 'Show 1 month',
  '3M': 'Show 3 months',
  '6M': 'Show 6 months',
  '1Y': 'Show 1 year',
  '5Y': 'Show 5 years',
  All: 'Show all loaded bars',
};

export function chartDateRangeTitle(range: ChartDateRange): string {
  return RANGE_TITLES[range];
}

/** The ranges that show a useful number of bars on a time frame. */
export function chartDateRanges(timeframe: ChartTimeframe | string): readonly ChartDateRange[] {
  if (isIntradayChartTimeframe(timeframe)) return ['1D', '5D', '1M', 'All'];
  if (timeframe === 'D') return ['1M', '3M', '6M', '1Y', '5Y', 'All'];
  if (timeframe === 'W') return ['6M', '1Y', '5Y', 'All'];
  return ['5Y', 'All'];
}

const dayOf = (bar: OHLCBar): string => bar.date.slice(0, 10);

const RANGE_MONTHS: Partial<Record<ChartDateRange, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '5Y': 60 };
const RANGE_DAYS: Partial<Record<ChartDateRange, number>> = { '1D': 1, '5D': 5 };

/** A day some months before, or the last day of that month when it is shorter. */
export function monthsBefore(day: string, months: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const count = year * 12 + (month - 1) - months;
  const toYear = Math.floor(count / 12);
  const toMonth = count - toYear * 12;
  const lastDate = new Date(Date.UTC(toYear, toMonth + 1, 0)).getUTCDate();
  return `${String(toYear).padStart(4, '0')}-${String(toMonth + 1).padStart(2, '0')}-${String(Math.min(date, lastDate)).padStart(2, '0')}`;
}

/** The first bar of a range that ends at the newest bar, or null when the bars held do not reach back that far. */
export function rangeStartIndex(bars: readonly OHLCBar[], range: ChartDateRange): number | null {
  if (bars.length === 0) return null;
  if (range === 'All') return 0;
  const days = RANGE_DAYS[range];
  if (days !== undefined) {
    let seen = 1;
    for (let index = bars.length - 1; index > 0; index -= 1) {
      if (dayOf(bars[index]) === dayOf(bars[index - 1])) continue;
      if (seen === days) return index;
      seen += 1;
    }
    return null;
  }
  const from = monthsBefore(dayOf(bars[bars.length - 1]), RANGE_MONTHS[range] ?? 1);
  if (dayOf(bars[0]) > from) return null;
  return firstBarOnOrAfter(bars, from);
}

/** The first bar on a day or after it. The newest bar when the day is later than all of them. */
export function firstBarOnOrAfter(bars: readonly OHLCBar[], day: string): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (dayOf(bars[middle]) < day) low = middle + 1;
    else high = middle;
  }
  return Math.min(low, Math.max(0, bars.length - 1));
}

export interface ChartDateHandle {
  getState(): Pick<ChartStoreState, 'chartTabs' | 'syncViewport'>;
  subscribe(listener: () => void): () => void;
}

/** A read that takes longer than this is not waited for. */
const PAGE_WAIT_MS = 20_000;
/** Enough for years of minutes. Then the oldest bar held is shown. */
const MAX_PAGES = 400;

const tabOf = (store: ChartDateHandle, tabId: string): ChartTabState | null =>
  store.getState().chartTabs.find((tab) => tab.id === tabId) ?? null;

/** What a tab shows. Another symbol or time frame ends the way back. */
const sceneOf = (tab: ChartTabState): string =>
  [tab.instrument?.exchange, tab.instrument?.symbol, tab.timeframe, tab.chartType].join('|');

function canReadOlder(tab: ChartTabState): boolean {
  return isIntradayChartTimeframe(tab.timeframe) && tab.intraday?.status === 'ready' && tab.intraday.nextBefore !== null;
}

/** Puts the view at the oldest bar, which has the chart read its next page. True when older bars came. */
function readOlderPage(store: ChartDateHandle, tabId: string): Promise<boolean> {
  const before = tabOf(store, tabId);
  if (!before?.intraday) return Promise.resolve(false);
  const scene = sceneOf(before);
  const held = before.intraday.bars.length;
  const cursor = before.intraday.nextBefore;
  return new Promise((resolve) => {
    let finish: (came: boolean) => void = () => undefined;
    const stop = store.subscribe(() => {
      const tab = tabOf(store, tabId);
      if (!tab?.intraday || sceneOf(tab) !== scene || tab.intraday.status !== 'ready') finish(false);
      else if (tab.intraday.loadingOlder) return;
      else if (tab.intraday.bars.length > held || tab.intraday.nextBefore !== cursor) finish(true);
    });
    const timer = setTimeout(() => finish(false), PAGE_WAIT_MS);
    finish = (came) => {
      stop();
      clearTimeout(timer);
      resolve(came);
    };
    store.getState().syncViewport({ startIndex: 0, endIndex: Math.min(200, before.displayBars.length) }, tabId);
    // The bars held are at their limit, or the page was refused: nothing is being read.
    const now = tabOf(store, tabId);
    if (now?.intraday && !now.intraday.loadingOlder && now.intraday.nextBefore === cursor) finish(false);
  });
}

export interface ChartDateResult {
  /** False when the chart was changed meanwhile, or has no bars. */
  shown: boolean;
  /** The oldest day held, when the chart could not go back as far as asked. */
  onlyFrom: string | null;
}

const NOTHING_SHOWN: ChartDateResult = { shown: false, onlyFrom: null };

let newestRequest = 0;

async function goBackUntil(
  store: ChartDateHandle,
  tabId: string,
  indexIn: (bars: readonly OHLCBar[]) => number | null,
  viewOf: (index: number, tab: ChartTabState) => Viewport,
): Promise<ChartDateResult> {
  newestRequest += 1;
  const request = newestRequest;
  const first = tabOf(store, tabId);
  if (!first || first.displayBars.length === 0) return NOTHING_SHOWN;
  const scene = sceneOf(first);
  for (let page = 0; ; page += 1) {
    const tab = tabOf(store, tabId);
    if (!tab || request !== newestRequest || sceneOf(tab) !== scene || tab.displayBars.length === 0) return NOTHING_SHOWN;
    const index = indexIn(tab.displayBars);
    const older = index === null && page < MAX_PAGES && canReadOlder(tab) && (await readOlderPage(store, tabId));
    if (older) continue;
    const latest = tabOf(store, tabId);
    if (!latest || request !== newestRequest || sceneOf(latest) !== scene) return NOTHING_SHOWN;
    store.getState().syncViewport(viewOf(index ?? 0, latest), tabId);
    return { shown: true, onlyFrom: index === null ? dayOf(latest.displayBars[0]) : null };
  }
}

export function showChartDateRange(store: ChartDateHandle, tabId: string, range: ChartDateRange): Promise<ChartDateResult> {
  return goBackUntil(store, tabId, (bars) => rangeStartIndex(bars, range), (index, tab) => ({
    startIndex: index,
    endIndex: tab.displayBars.length + getAllowedFutureBars(0, tab.futureMarginMode),
  }));
}

/** Puts a day in the middle of the chart and keeps the zoom. */
export function goToChartDate(store: ChartDateHandle, tabId: string, day: string): Promise<ChartDateResult> {
  const tab = tabOf(store, tabId);
  const span = Math.max(20, tab ? tab.viewport.endIndex - tab.viewport.startIndex : 0);
  return goBackUntil(
    store,
    tabId,
    (bars) => (dayOf(bars[0]) > day ? null : firstBarOnOrAfter(bars, day)),
    (index) => {
      const startIndex = Math.max(0, index - Math.floor(span / 2));
      return { startIndex, endIndex: startIndex + span };
    },
  );
}
