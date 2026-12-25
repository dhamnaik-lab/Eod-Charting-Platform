// Intraday bars on a chart tab (IEOD-01, phase I6).
//
// The backend builds the bars of one tick, second, minute, hour or range time
// frame and returns them a page at a time, newest page first (phase I5; range
// bars since phase I8). This module
// turns those pages into chart bars and keeps them on the tab. The tab's daily
// history (`rawBars`) is never touched, so D, W, M, Q and Y stay as they are.

import { isIntradayChartTimeframe, isTradeBuiltChartTimeframe } from '@/engine/chartTimeframeKind';
import type { ChartTimeframe, OHLCBar } from '@/engine/types';
import {
  createDefaultViewport,
} from '@/features/charts/chartDataUtils';
import { buildChartDisplayBars } from '@/features/charts/chartTypeTransformService';
import {
  drawingRemapOptionsForExchange,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import { setScopedDrawings } from '@/features/charts/drawingScopeService';
import {
  buildIntradayDailyCloses,
  withPreviousDayCloses,
  type IntradayDailyCloses,
} from '@/features/charts/intradayPreviousClose';
import { clampViewport } from '@/engine/ScaleManager';
import type {
  DesktopApi,
  InstrumentKey,
  IntradayHistoryBar,
  IntradayHistoryResult,
} from '@/platform';
import type { ChartStoreState, ChartTabIntradayState, ChartTabState } from '@/store/chartStoreTypes';
import {
  createIntradayBarMarker,
  createIntradayChartView,
  type IntradayBarMarks,
  type IntradayChartView,
} from '@/features/intraday/intradayChartView';
import { neutralIntradaySettings } from '@/features/intraday/intradaySettings';
import {
  joinIntradayChartNotes,
  notesOfIntradayPage,
  type IntradayChartNotes,
} from '@/features/intraday/intradayMaintenance';

/** Bars asked for in one page: the most the read gives. */
export const INTRADAY_CHART_PAGE_BARS = 4_096;
/** A chart stops loading older pages here. Zooming to a longer time frame shows more history. */
export const MAX_INTRADAY_CHART_BARS = 250_000;
/** How many empty pages are read on before giving up. A page stopped by its record cap can hold no bar. */
const MAX_PAGE_READS = 64;
/** The read's range: everything stored. The read finds files by listing, so a wide range costs nothing. */
const RANGE_FROM_US = 0;
const RANGE_TO_US = Date.UTC(2100, 0, 1) * 1_000;

export function intradayChartKey(instrument: InstrumentKey, timeframe: string): string {
  return `${instrument.exchange}|${instrument.symbol}|${timeframe}`;
}

/** The tab's intraday bars for this symbol and time frame, or none when it holds bars of another. */
export function intradayBarsForChart(
  intraday: ChartTabIntradayState | null | undefined,
  instrument: InstrumentKey | null,
  timeframe: string,
): OHLCBar[] {
  if (!intraday || !instrument) return [];
  return intraday.key === intradayChartKey(instrument, timeframe) ? intraday.bars : [];
}

/** The bars a tab's chart is built from: the daily history, or the intraday bars on an intraday time frame. */
export function chartSourceBars(
  tab: Pick<ChartTabState, 'rawBars' | 'intraday' | 'instrument'>,
  timeframe: ChartTimeframe,
  instrument: InstrumentKey | null = tab.instrument,
): OHLCBar[] {
  return isIntradayChartTimeframe(timeframe)
    ? intradayBarsForChart(tab.intraday, instrument, timeframe)
    : tab.rawBars;
}

/** The view of a chart that has no settings to go by: the PC's clock, bar starts, days on UTC. */
const DEFAULT_INTRADAY_CHART_VIEW: IntradayChartView = createIntradayChartView(
  neutralIntradaySettings(0),
  { kind: 'pcLocal' },
  0,
);

/**
 * One backend bar as a chart bar. `date` is the bar's start or end ("Bar time
 * shows") on the chart clock (design D2), written as YYYY-MM-DDTHH:mm:ss.
 * `timestamp` is always the bar's start in milliseconds, so drawings and
 * paging do not move when the clock or the shown time changes.
 */
export function toIntradayChartBar(
  bar: IntradayHistoryBar,
  mark: (startUs: number, endUs: number) => IntradayBarMarks = createIntradayBarMarker(DEFAULT_INTRADAY_CHART_VIEW),
): OHLCBar {
  const marks = mark(bar.startUs, bar.endUs);
  return {
    date: marks.date,
    timestamp: Math.floor(bar.startUs / 1_000),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    dayKey: marks.dayKey,
    sessionKey: marks.sessionKey,
  };
}

export interface IntradayChartPage {
  bars: OHLCBar[];
  nextBefore: string | null;
  finestTimeFrame: string | null;
  /** What the read reported about the spike filter and stale bars. Left out when nothing. */
  notes?: IntradayChartNotes;
}

/**
 * Reads one page of bars that ends before `before` (the newest page when it is
 * null). A page the backend stopped at its record cap can be empty and still
 * have older bars behind it, so the read goes on until it has bars or the
 * history ends.
 */
export async function readIntradayChartPage(
  api: Pick<DesktopApi, 'getIntradayHistory'>,
  instrument: InstrumentKey,
  timeframe: string,
  before: string | null,
  view: IntradayChartView = DEFAULT_INTRADAY_CHART_VIEW,
): Promise<IntradayChartPage> {
  const mark = createIntradayBarMarker(view);
  let cursor = before;
  let result: IntradayHistoryResult | null = null;
  let notes: IntradayChartNotes | undefined;
  for (let read = 0; read < MAX_PAGE_READS; read += 1) {
    result = await api.getIntradayHistory({
      version: 1,
      symbol: instrument.symbol,
      exchange: instrument.exchange,
      timeFrame: timeframe,
      fromUs: RANGE_FROM_US,
      toUs: RANGE_TO_US,
      limit: INTRADAY_CHART_PAGE_BARS,
      ...(cursor !== null ? { before: cursor } : {}),
    });
    cursor = result.historyPage.nextBefore;
    // A read that holds no bar can still have dropped a bar of left-out trades.
    notes = joinIntradayChartNotes(notes, notesOfIntradayPage(result));
    if (result.bars.length > 0 || cursor === null) break;
  }
  return {
    bars: (result?.bars ?? []).map((bar) => toIntradayChartBar(bar, mark)),
    nextBefore: cursor,
    finestTimeFrame: result?.finestTimeFrame ?? null,
    ...(notes ? { notes } : {}),
  };
}

/** What an intraday chart says when the read found nothing to draw. */
export function emptyIntradayMessage(symbol: string, timeframe: string, finestTimeFrame: string | null): string {
  if (finestTimeFrame === null) {
    return `${symbol} has no intraday data. Import ticks or 1-minute bars with File > Import Data.`;
  }
  if (finestTimeFrame !== '1t' && isTradeBuiltChartTimeframe(timeframe)) {
    return `${symbol} has 1-minute bars; a ${timeframe} chart needs ticks.`;
  }
  return `${symbol} has no bars to show on a ${timeframe} chart.`;
}

function isCurrent(tab: ChartTabState, key: string): boolean {
  return (
    tab.instrument !== null
    && isIntradayChartTimeframe(tab.timeframe)
    && intradayChartKey(tab.instrument, tab.timeframe) === key
  );
}

/** Marks the start of a first load. Bars of another symbol or time frame are dropped. */
export function startIntradayLoadOnTab(tab: ChartTabState, key: string): ChartTabState {
  if (!isCurrent(tab, key)) return tab;
  return {
    ...tab,
    intraday: {
      key,
      status: 'loading',
      bars: [],
      nextBefore: null,
      finestTimeFrame: null,
      message: null,
      loadingOlder: false,
    },
  };
}

/**
 * Puts a page of bars on the tab. A first page replaces what the tab shows and
 * opens on the newest bars. An older page goes in front, and the view and the
 * drawings stay on the bars they were on. A page for another symbol or time
 * frame than the tab shows now is dropped.
 */
export function applyIntradayPageToTab(
  tab: ChartTabState,
  key: string,
  page: IntradayChartPage,
  mode: 'first' | 'older',
): ChartTabState {
  if (!isCurrent(tab, key) || !tab.instrument) return tab;
  const heldBars = mode === 'older' && tab.intraday?.key === key ? tab.intraday.bars : [];
  const joined = heldBars.length > 0
    ? [...page.bars, withoutOlderBarsMark(heldBars[0]), ...heldBars.slice(1)]
    : page.bars;
  // IEOD-01 I7: while older bars exist that are not loaded, the first bar
  // says so: its day may be loaded in part, and VWAP and the pivot levels do
  // not show a value that needs the whole day. The cap on loaded bars leaves
  // older bars unread too.
  // UX-01: an older page can also bring the day before the first day held.
  const dailyCloses = tab.intraday?.key === key ? tab.intraday.dailyCloses : undefined;
  const bars = withPreviousDayCloses(markOlderBars(joined, page.nextBefore !== null), dailyCloses?.rows);
  const finestTimeFrame = page.finestTimeFrame ?? tab.intraday?.finestTimeFrame ?? null;
  // The notes follow the loaded bars: an older page adds to them, a first page starts over.
  const heldNotes = mode === 'older' && tab.intraday?.key === key ? tab.intraday.notes : undefined;
  const notes = joinIntradayChartNotes(heldNotes, page.notes);
  const intraday: ChartTabIntradayState = {
    key,
    status: 'ready',
    bars,
    nextBefore: bars.length >= MAX_INTRADAY_CHART_BARS ? null : page.nextBefore,
    finestTimeFrame,
    message: bars.length === 0 ? emptyIntradayMessage(tab.instrument.symbol, tab.timeframe, finestTimeFrame) : null,
    loadingOlder: false,
    ...(notes ? { notes } : {}),
    ...(dailyCloses ? { dailyCloses } : {}),
  };
  const displayBars = buildChartDisplayBars(bars, tab.timeframe, tab.chartType, tab.renkoBrickSize, tab.renkoSettings);
  const added = displayBars.length - tab.displayBars.length;
  const viewport = mode === 'older' && tab.displayBars.length > 0
    ? clampViewport(
        { startIndex: tab.viewport.startIndex + added, endIndex: tab.viewport.endIndex + added },
        displayBars.length,
        5,
        tab.futureMarginMode,
      )
    : createDefaultViewport(displayBars.length, tab.futureMarginMode);
  const drawings = remapDrawingsAcrossTimeframe(
    tab.drawings,
    tab.displayBars,
    displayBars,
    drawingRemapOptionsForExchange(tab.instrument?.exchange),
  );
  return {
    ...tab,
    intraday,
    displayBars,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

function withoutOlderBarsMark(bar: OHLCBar): OHLCBar {
  if (bar.olderBarsNotLoaded === undefined) return bar;
  const { olderBarsNotLoaded: _mark, ...rest } = bar;
  return rest;
}

function markOlderBars(bars: OHLCBar[], olderBarsExist: boolean): OHLCBar[] {
  const first = bars[0];
  if (!first || (first.olderBarsNotLoaded === true) === olderBarsExist) return bars;
  const marked = olderBarsExist ? { ...first, olderBarsNotLoaded: true } : withoutOlderBarsMark(first);
  return [marked, ...bars.slice(1)];
}

export function applyIntradayErrorToTab(tab: ChartTabState, key: string, message: string): ChartTabState {
  if (!isCurrent(tab, key)) return tab;
  const held = tab.intraday?.key === key ? tab.intraday : null;
  return {
    ...tab,
    intraday: {
      key,
      status: held && held.bars.length > 0 ? 'ready' : 'error',
      bars: held?.bars ?? [],
      nextBefore: held?.nextBefore ?? null,
      finestTimeFrame: held?.finestTimeFrame ?? null,
      message,
      loadingOlder: false,
      ...(held?.notes ? { notes: held.notes } : {}),
      ...(held?.dailyCloses ? { dailyCloses: held.dailyCloses } : {}),
    },
  };
}

function setLoadingOlder(tab: ChartTabState, key: string): ChartTabState {
  if (!isCurrent(tab, key) || tab.intraday?.key !== key) return tab;
  return { ...tab, intraday: { ...tab.intraday, loadingOlder: true } };
}

/** True when the tab shows an intraday time frame and holds no bars for it yet. */
export function needsIntradayLoad(tab: ChartTabState): boolean {
  if (!tab.instrument || !isIntradayChartTimeframe(tab.timeframe)) return false;
  return tab.intraday?.key !== intradayChartKey(tab.instrument, tab.timeframe);
}

/** UX-01: true when the tab's intraday bars were not compared with the daily bars it holds now. */
export function needsIntradayDailyCloses(tab: ChartTabState): boolean {
  const intraday = tab.intraday;
  if (!tab.instrument || !intraday || !isIntradayChartTimeframe(tab.timeframe)) return false;
  if (intraday.key !== intradayChartKey(tab.instrument, tab.timeframe)) return false;
  if (intraday.status !== 'ready' || intraday.bars.length === 0) return false;
  return tab.loadedAdjusted !== null && tab.rawBars.length > 0 && intraday.dailyCloses?.source !== tab.rawBars;
}

/** Puts the previous trading day's close on the intraday bars. The view, the drawings and the prices stay as they are. */
export function applyIntradayDailyClosesToTab(tab: ChartTabState, dailyCloses: IntradayDailyCloses): ChartTabState {
  const intraday = tab.intraday;
  if (!intraday || dailyCloses.source !== tab.rawBars || !needsIntradayDailyCloses(tab)) return tab;
  const bars = withPreviousDayCloses(intraday.bars, dailyCloses.rows);
  const next = { ...tab, intraday: { ...intraday, bars, dailyCloses } };
  if (bars === intraday.bars) return next;
  return {
    ...next,
    displayBars: buildChartDisplayBars(bars, tab.timeframe, tab.chartType, tab.renkoBrickSize, tab.renkoSettings),
  };
}

/** True when the view is near the oldest bar held and the backend has older ones. */
export function wantsOlderIntradayBars(tab: ChartTabState): boolean {
  const intraday = tab.intraday;
  if (!tab.instrument || !intraday || !isIntradayChartTimeframe(tab.timeframe)) return false;
  if (intraday.key !== intradayChartKey(tab.instrument, tab.timeframe)) return false;
  if (intraday.status !== 'ready' || intraday.loadingOlder || intraday.nextBefore === null) return false;
  if (intraday.bars.length >= MAX_INTRADAY_CHART_BARS) return false;
  const span = Math.max(1, tab.viewport.endIndex - tab.viewport.startIndex);
  return tab.viewport.startIndex < Math.max(50, span);
}

/**
 * The line an intraday chart shows in place of bars: that it is loading, why
 * it is empty, or what went wrong. Null when the chart has bars or is not on
 * an intraday time frame.
 */
export function intradayChartNotice(
  tab: Pick<ChartTabState, 'instrument' | 'timeframe' | 'intraday'> | null | undefined,
): string | null {
  if (!tab || !tab.instrument || !isIntradayChartTimeframe(tab.timeframe)) return null;
  const intraday = tab.intraday;
  if (!intraday || intraday.key !== intradayChartKey(tab.instrument, tab.timeframe) || intraday.status === 'loading') {
    return `Loading ${tab.timeframe} bars for ${tab.instrument.symbol}...`;
  }
  if (intraday.bars.length > 0) return null;
  return intraday.message ?? emptyIntradayMessage(tab.instrument.symbol, tab.timeframe, intraday.finestTimeFrame);
}

interface IntradayControllerDeps {
  getApi: () => (Pick<DesktopApi, 'getIntradayHistory'> & Partial<Pick<DesktopApi, 'getEodData'>>) | null;
  getState: () => Pick<ChartStoreState, 'chartTabs'> & Partial<Pick<ChartStoreState, 'snapshot'>>;
  setState: (updater: (state: ChartStoreState) => Partial<ChartStoreState>) => void;
  /** How bars of this exchange name are shown: the chart clock and the Intraday settings. */
  getView?: (exchange: string) => IntradayChartView;
  /** Resolves once the settings `getView` reads are the open database's. */
  whenViewReady?: () => Promise<void>;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'The intraday bars could not be read.';
}

/** IEOD-01 I8: what the read says when a range chart is asked for and the symbol has no price step. */
const NO_PRICE_STEP = 'has no price step yet';
export const PRICE_STEP_WHERE = 'Set it in the time frame menu, under Ranges.';

/** What a chart shows when its intraday read failed: the read's own words, and where to set a missing price step. */
export function intradayReadErrorText(error: unknown): string {
  const text = errorText(error);
  return text.includes(NO_PRICE_STEP) ? `${text} ${PRICE_STEP_WHERE}` : text;
}

export function createChartIntradayController(deps: IntradayControllerDeps) {
  const updateTab = (tabId: string, updater: (tab: ChartTabState) => ChartTabState) => {
    deps.setState((state) => {
      let changed = false;
      const chartTabs = state.chartTabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const next = updater(tab);
        if (next !== tab) changed = true;
        return next;
      });
      return changed ? { chartTabs } : {};
    });
  };
  const findTab = (tabId: string) => deps.getState().chartTabs.find((tab) => tab.id === tabId) ?? null;
  /** Counts reloads. A page read before a reload was shown another way, or is of older data, and is dropped. */
  let generation = 0;

  const load = async (tabId: string, mode: 'first' | 'older'): Promise<void> => {
    const api = deps.getApi();
    const tab = findTab(tabId);
    if (!api || !tab || !tab.instrument) return;
    if (mode === 'first' ? !needsIntradayLoad(tab) : !wantsOlderIntradayBars(tab)) return;
    const instrument = tab.instrument;
    const timeframe = tab.timeframe;
    const key = intradayChartKey(instrument, timeframe);
    const before = mode === 'older' ? tab.intraday?.nextBefore ?? null : null;
    const startedIn = generation;
    updateTab(tabId, (current) => (mode === 'first' ? startIntradayLoadOnTab(current, key) : setLoadingOlder(current, key)));
    try {
      // The settings of a database that was just opened may still be on their way.
      if (deps.whenViewReady) {
        await deps.whenViewReady();
        if (startedIn !== generation) return;
      }
      const view = deps.getView?.(instrument.exchange);
      const page = await readIntradayChartPage(api, instrument, timeframe, before, view);
      if (startedIn !== generation) return;
      updateTab(tabId, (current) => {
        // An older page only fits the bars it was read behind.
        if (mode === 'older' && current.intraday?.nextBefore !== before) return current;
        return applyIntradayPageToTab(current, key, page, mode);
      });
    } catch (error) {
      if (startedIn !== generation) return;
      updateTab(tabId, (current) => applyIntradayErrorToTab(current, key, intradayReadErrorText(error)));
    }
  };

  /** The daily bars whose unadjusted closes are being read, by tab. */
  const readingClosesFor = new Map<string, OHLCBar[]>();

  /**
   * UX-01: compares a tab's intraday bars with its daily bars. Adjusted daily
   * bars need the unadjusted closes too, since intraday prices are not
   * adjusted. When those cannot be read, the change goes by the loaded intraday
   * bars alone.
   */
  const ensureDailyCloses = async (tabId: string): Promise<void> => {
    const tab = findTab(tabId);
    if (!tab?.instrument || !needsIntradayDailyCloses(tab)) return;
    const source = tab.rawBars;
    let unadjusted: Array<{ date: string; close: number }> | null = null;
    if (tab.loadedAdjusted) {
      if (readingClosesFor.get(tabId) === source) return;
      readingClosesFor.set(tabId, source);
      try {
        const result = await deps.getApi()?.getEodData?.({
          symbol: tab.instrument.symbol,
          exchange: tab.instrument.exchange,
          adjusted: false,
          includeDividendAdjustments: false,
          includeRightsAdjustments: false,
          databasePath: deps.getState().snapshot?.activeDatabasePath ?? null,
        });
        unadjusted = result?.bars ?? [];
      } catch {
        unadjusted = [];
      } finally {
        if (readingClosesFor.get(tabId) === source) readingClosesFor.delete(tabId);
      }
    }
    const dailyCloses = buildIntradayDailyCloses(source, unadjusted);
    updateTab(tabId, (current) => applyIntradayDailyClosesToTab(current, dailyCloses));
  };

  return {
    ensureIntradayDailyCloses: ensureDailyCloses,
    ensureIntradayBars: (tabId: string) => load(tabId, 'first'),
    loadOlderIntradayBars: (tabId: string) => load(tabId, 'older'),
    /** After an import or a change of settings: open intraday charts drop their bars and read again. */
    reloadIntradayCharts: () => {
      generation += 1;
      deps.setState((state) => {
        if (!state.chartTabs.some((tab) => tab.intraday)) return {};
        return {
          chartTabs: state.chartTabs.map((tab) => {
            if (!tab.intraday) return tab;
            const cleared = { ...tab, intraday: null };
            if (!isIntradayChartTimeframe(tab.timeframe)) return cleared;
            return {
              ...cleared,
              displayBars: [],
              viewport: createDefaultViewport(0, tab.futureMarginMode),
              visibleBarCount: 0,
              hoverBar: null,
            };
          }),
        };
      });
    },
  };
}
