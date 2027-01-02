// Intraday bars on a chart tab (IEOD-01, phase I6).
//
// The backend builds the bars of one tick, second, minute, hour or range time
// frame and returns them a page at a time, newest page first (phase I5; range
// bars since phase I8). This module
// turns those pages into chart bars and keeps them on the tab. The tab's daily
// history (`rawBars`) is never touched, so D, W, M, Q and Y stay as they are.

import { isIntradayChartTimeframe, isTradeBuiltChartTimeframe } from '@/engine/chartTimeframeKind';
import { isRenkoBarSeries } from '@/engine/drawingAnchorBars';
import type { ChartTimeframe, OHLCBar } from '@/engine/types';
import {
  createDefaultViewport,
  toBar,
} from '@/features/charts/chartDataUtils';
import {
  buildChartDisplayBars,
  normalizeRenkoSettings,
  renkoNeedsOlderBars,
} from '@/features/charts/chartTypeTransformService';
import {
  applyCompareOverlayIntraday,
  compareIntradayKey,
  compareIntradayWindowFromBars,
  type CompareIntradayWindow,
} from '@/features/charts/compareOverlayService';
import {
  drawingRemapOptionsForExchange,
  remapDrawingsAcrossTimeframe,
} from '@/features/charts/drawingTimeframeAnchorService';
import { drawingsForChartPrices } from '@/features/charts/chartDrawingPrices';
import { setScopedDrawings } from '@/features/charts/drawingScopeService';
import {
  asFutureOf,
  canTakeFuturesVolume,
  createIndexFuturesList,
  keepFuturesVolume,
  liveFutureOf,
  withLiveFuturesVolume,
  withStoredFuturesVolume,
} from '@/features/charts/indexFuturesVolume';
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
  IntradayRenkoInput,
  LiveDayBar,
} from '@/platform';
import { weekStartsOnForExchange } from '@/features/intraday/intradayViewSettings';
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

/** What a chart says about its Renko bricks. */
type RenkoOfChart = Partial<Pick<ChartTabState, 'chartType' | 'renkoSettings' | 'renkoBrickSize'>>;
type KeyOfChart = Pick<ChartTabState, 'instrument' | 'timeframe'> & RenkoOfChart;

/**
 * What the backend is asked for when it makes the bricks of a chart: from every price, on a chart in ticks, seconds
 * or ranges. Null when the chart is made from the bars of its time frame.
 */
export function renkoFromEveryPrice(chart: RenkoOfChart, timeframe: string): IntradayRenkoInput | null {
  if (chart.chartType !== 'renko' || !isTradeBuiltChartTimeframe(timeframe)) return null;
  const settings = normalizeRenkoSettings(chart.renkoSettings, chart.renkoBrickSize);
  if (settings.priceSource !== 'every_price') return null;
  switch (settings.boxSizeMode) {
    case 'traditional':
      return { size: 'points', value: String(settings.boxSize) };
    case 'percent':
      return { size: 'percent', value: String(settings.percent) };
    case 'atr':
      return { size: 'atr' };
  }
}

export function intradayChartKey(
  instrument: InstrumentKey,
  timeframe: string,
  renko: IntradayRenkoInput | null = null,
): string {
  const bricks = renko ? `|renko ${renko.size} ${renko.value ?? ''}` : '';
  return `${instrument.exchange}|${instrument.symbol}|${timeframe}${bricks}`;
}

/** The key of the intraday bars that a chart needs now. */
export function intradayKeyOfChart(chart: KeyOfChart): string | null {
  return chart.instrument
    ? intradayChartKey(chart.instrument, chart.timeframe, renkoFromEveryPrice(chart, chart.timeframe))
    : null;
}

/** The tab's intraday bars for this symbol and time frame, or none when it holds bars of another. */
export function intradayBarsForChart(
  intraday: ChartTabIntradayState | null | undefined,
  instrument: InstrumentKey | null,
  timeframe: string,
  chart: RenkoOfChart = {},
): OHLCBar[] {
  if (!intraday || !instrument) return [];
  const key = intradayChartKey(instrument, timeframe, renkoFromEveryPrice(chart, timeframe));
  return intraday.key === key ? intraday.bars : [];
}

/** The bars a tab's chart is built from: the daily history, or the intraday bars on an intraday time frame. */
export function chartSourceBars(
  tab: Pick<ChartTabState, 'rawBars' | 'intraday' | 'instrument' | 'liveDay'> & RenkoOfChart,
  timeframe: ChartTimeframe,
  instrument: InstrumentKey | null = tab.instrument,
): OHLCBar[] {
  return isIntradayChartTimeframe(timeframe)
    ? intradayBarsForChart(tab.intraday, instrument, timeframe, tab)
    : withLiveDay(tab.rawBars, tab.liveDay, instrument);
}

/**
 * The stored daily bars with the bar of today from a running feed. The stored bars themselves stay as they are: the
 * Scanner, patterns and backtests go by them.
 */
export function withLiveDay(
  rawBars: OHLCBar[],
  liveDay: ChartTabState['liveDay'],
  instrument: InstrumentKey | null,
): OHLCBar[] {
  const last = rawBars[rawBars.length - 1];
  if (!liveDay || !instrument || !last || liveDay.of !== `${instrument.exchange}:${instrument.symbol}`) return rawBars;
  const { hasDailyFile, ...day } = liveDay.bar;
  if (last.date > day.date || (last.date === day.date && hasDailyFile)) return rawBars;
  const before = last.date === day.date ? rawBars.slice(0, -1) : rawBars;
  const bar = toBar({ ...day, prevClose: before[before.length - 1]?.close ?? null });
  return [...before, liveDay.isOver ? bar : { ...bar, unfinished: true }];
}

/** Puts the bar of today on a daily or longer chart. Returns the same tab when nothing is new. */
export function applyLiveDayToTab(tab: ChartTabState, of: string, bar: LiveDayBar): ChartTabState {
  const { instrument } = tab;
  if (!instrument || of !== `${instrument.exchange}:${instrument.symbol}` || isIntradayChartTimeframe(tab.timeframe)) return tab;
  if (tab.rawBars.length === 0) return tab;
  const known = tab.liveDay?.of === of ? tab.liveDay.bar : null;
  if (known && !tab.liveDay?.isOver && (Object.keys(bar) as (keyof LiveDayBar)[]).every((key) => known[key] === bar[key])) return tab;
  const next = { ...tab, liveDay: { of, bar } };
  const displayBars = buildChartDisplayBars(
    chartSourceBars(next, tab.timeframe), tab.timeframe, tab.chartType, tab.renkoBrickSize, tab.renkoSettings,
    weekStartsOnForExchange(instrument.exchange),
  );
  return { ...next, ...withDisplayBars(tab, displayBars) };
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

const BRICK_IS_UNFINISHED = 1 << 16;

/**
 * A Renko brick of the backend as a chart bar. Its date is that of the price that finished it. Its timestamp is that
 * of the price that began it, which stays the same when it is finished, so a drawing on it stays there.
 */
function toRenkoBrick(
  brick: IntradayHistoryBar,
  mark: (startUs: number, endUs: number) => IntradayBarMarks,
  newestBoxSize: number | null,
): OHLCBar {
  const isComplete = (brick.flags & BRICK_IS_UNFINISHED) === 0;
  const bar = toIntradayChartBar(brick, () => mark(brick.endUs, brick.endUs));
  const boxSize = isComplete ? Number(Math.abs(brick.close - brick.open).toFixed(8)) : newestBoxSize;
  return {
    ...bar,
    renkoDirection: brick.close >= brick.open ? 'up' : 'down',
    ...(boxSize !== null ? { renkoBoxSize: boxSize } : {}),
    renkoComplete: isComplete,
    renkoSourceTimestamp: bar.timestamp,
    renkoBrickOrdinal: brick.openInterest + 1,
  };
}

/**
 * The bars or bricks of an answer. While a feed runs the last bar can still change: a bar of the clock until its time
 * is over, and `untilNext` until there is a next one.
 */
function toChartBars(
  { bars, renko }: Pick<IntradayHistoryResult, 'bars' | 'renko'>,
  mark: (startUs: number, endUs: number) => IntradayBarMarks,
  { feedRuns = false, untilNext = false } = {},
): OHLCBar[] {
  if (renko) return bars.map((bar) => toRenkoBrick(bar, mark, renko.boxSize));
  const chartBars = bars.map((bar) => toIntradayChartBar(bar, mark));
  const newest = bars.length - 1;
  if (feedRuns && newest >= 0 && (untilNext || bars[newest].endUs > Date.now() * 1_000)) chartBars[newest].unfinished = true;
  return chartBars;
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
  {
    renko = null,
    feedRuns = false,
    fromUs = RANGE_FROM_US,
    toUs = RANGE_TO_US,
  }: { renko?: IntradayRenkoInput | null; feedRuns?: boolean; fromUs?: number; toUs?: number } = {},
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
      fromUs,
      toUs,
      limit: INTRADAY_CHART_PAGE_BARS,
      ...(cursor !== null ? { before: cursor } : {}),
      ...(renko ? { renko } : {}),
    });
    cursor = result.historyPage.nextBefore;
    // A read that holds no bar can still have dropped a bar of left-out trades.
    notes = joinIntradayChartNotes(notes, notesOfIntradayPage(result));
    if (result.bars.length > 0 || cursor === null) break;
  }
  return {
    bars: result ? toChartBars(result, mark, { feedRuns: feedRuns && before === null }) : [],
    nextBefore: cursor,
    finestTimeFrame: result?.finestTimeFrame ?? null,
    ...(notes ? { notes } : {}),
  };
}

/** Maximum pages read to align a compare overlay to the primary tab's loaded window. */
export const MAX_COMPARE_INTRADAY_PAGES = Math.ceil(MAX_INTRADAY_CHART_BARS / INTRADAY_CHART_PAGE_BARS);

/** Reads stored intraday bars within `[fromUs, toUs)` oldest-first, bounded to `MAX_INTRADAY_CHART_BARS`. */
export async function readIntradayBarsInRange(
  api: Pick<DesktopApi, 'getIntradayHistory'>,
  instrument: InstrumentKey,
  timeframe: string,
  fromUs: number,
  toUs: number,
  view: IntradayChartView = DEFAULT_INTRADAY_CHART_VIEW,
): Promise<OHLCBar[]> {
  if (!Number.isSafeInteger(fromUs) || !Number.isSafeInteger(toUs) || toUs <= fromUs) return [];
  const pages: OHLCBar[][] = [];
  let cursor: string | null = null;
  let totalBars = 0;
  for (let read = 0; read < MAX_COMPARE_INTRADAY_PAGES; read += 1) {
    const page = await readIntradayChartPage(api, instrument, timeframe, cursor, view, { fromUs, toUs });
    if (page.bars.length > 0) {
      pages.push(page.bars);
      totalBars += page.bars.length;
    }
    cursor = page.nextBefore;
    if (cursor === null || totalBars >= MAX_INTRADAY_CHART_BARS) break;
  }
  const bars = pages.reverse().flat();
  return bars.length > MAX_INTRADAY_CHART_BARS ? bars.slice(bars.length - MAX_INTRADAY_CHART_BARS) : bars;
}

/** Primary tab's loaded UTC microsecond window eligible for time-based intraday compare sync. */
export function compareIntradayWindowForTab(
  tab: Pick<ChartTabState, 'instrument' | 'timeframe' | 'chartType' | 'renkoSettings' | 'renkoBrickSize' | 'intraday'>,
): CompareIntradayWindow | null {
  if (!tab.instrument || !tab.intraday || tab.intraday.status !== 'ready' || tab.intraday.key !== intradayKeyOfChart(tab)) {
    return null;
  }
  return compareIntradayWindowFromBars(tab.timeframe, tab.chartType, tab.intraday.bars);
}

/** True when any compare overlay on a ready time-based intraday tab lacks bars for the current window. */
export function needsCompareIntradayLoad(
  tab: Pick<
    ChartTabState,
    'instrument' | 'timeframe' | 'chartType' | 'renkoSettings' | 'renkoBrickSize' | 'intraday' | 'compareOverlays'
  >,
): boolean {
  if (!tab.compareOverlays?.length) return false;
  const window = compareIntradayWindowForTab(tab);
  if (!window) return false;
  return tab.compareOverlays.some(
    (overlay) => overlay.intraday?.key !== compareIntradayKey(overlay.instrument, tab.timeframe, window),
  );
}

/** True when a chart is built from trades and the symbol has none. A chart in seconds can have 1-second bars instead. */
function needsFinerData(timeframe: string, finestTimeFrame: string | null): boolean {
  if (finestTimeFrame === '1t' || !isTradeBuiltChartTimeframe(timeframe)) return false;
  return !(finestTimeFrame === '1s' && /^\d+s$/.test(timeframe));
}

/** What an intraday chart says when the read found nothing to draw. */
export function emptyIntradayMessage(symbol: string, timeframe: string, finestTimeFrame: string | null): string {
  if (finestTimeFrame === null) {
    return `${symbol} has no intraday data. Import ticks or 1-minute bars with File > Import Data.`;
  }
  if (needsFinerData(timeframe, finestTimeFrame)) {
    const bars = finestTimeFrame === '1s' ? '1-second' : '1-minute';
    return `${symbol} has ${bars} bars; a ${timeframe} chart needs ticks.`;
  }
  return `${symbol} has no bars to show on a ${timeframe} chart.`;
}

/** The bars that the drawings of a tab are on. */
export function drawingBarsOf(tab: ChartTabState): { bars: OHLCBar[]; areRemembered: boolean } {
  const { drawingsFrom, instrument } = tab;
  return drawingsFrom && instrument && drawingsFrom.of === `${instrument.exchange}:${instrument.symbol}`
    ? { bars: drawingsFrom.bars, areRemembered: true }
    : { bars: tab.displayBars, areRemembered: false };
}

/** The drawings on new bars. Without new bars they stay as they are, to find their places when there are some. */
function drawingsOnBars(tab: ChartTabState, displayBars: OHLCBar[]): Partial<ChartTabState> {
  const from = drawingBarsOf(tab);
  if (displayBars.length === 0 && from.areRemembered) return {};
  const drawings = drawingsForChartPrices({ ...tab, displayBars }, remapDrawingsAcrossTimeframe(tab.drawings, from.bars, displayBars, {
    ...drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe),
    ...(from.areRemembered ? { sameLoadedBars: true } : {}),
  }));
  return {
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    ...(tab.drawingsFrom ? { drawingsFrom: null } : {}),
  };
}

/** The bars that a chart draws, or why its bricks cannot be made: then another chart type can still draw the bars. */
function tryDisplayBars(tab: ChartTabState, bars: OHLCBar[]): { displayBars: OHLCBar[]; displayError?: string } {
  try {
    return {
      displayBars: buildChartDisplayBars(
        bars, tab.timeframe, tab.chartType, tab.renkoBrickSize, tab.renkoSettings, weekStartsOnForExchange(tab.instrument?.exchange),
      ),
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { displayBars: [], displayError: error.message };
  }
}

function isCurrent(tab: ChartTabState, key: string): boolean {
  return isIntradayChartTimeframe(tab.timeframe) && intradayKeyOfChart(tab) === key;
}

/**
 * The chart with its bars made from the daily and intraday bars it holds, after a sheet gave it another time frame or
 * chart type. It has no bars while those of its time frame are not read yet. The view and the drawings are the caller's.
 */
export function withBarsOfHeldData(tab: ChartTabState): ChartTabState {
  const { displayBars, displayError } = tryDisplayBars(tab, chartSourceBars(tab, tab.timeframe));
  const held = tab.intraday;
  if (!held || !isCurrent(tab, held.key) || held.displayError === displayError) return { ...tab, displayBars };
  const { displayError: _before, ...intraday } = held;
  return { ...tab, displayBars, intraday: { ...intraday, ...(displayError ? { displayError } : {}) } };
}

/**
 * The end of a read whose chart shows something else by now: its page is dropped. The chart no longer waits for it, so
 * that it asks again when it comes back to this time frame or chart type.
 */
function withoutDroppedRead(tab: ChartTabState, key: string): ChartTabState {
  const held = tab.intraday;
  if (held?.key !== key) return tab;
  if (held.status === 'loading') return { ...tab, intraday: null };
  return held.loadingOlder ? { ...tab, intraday: { ...held, loadingOlder: false } } : tab;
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
  if (!isCurrent(tab, key) || !tab.instrument) return withoutDroppedRead(tab, key);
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
  const { displayBars, displayError } = tryDisplayBars(tab, bars);
  // The bars that are there stay, and the bricks of them.
  if (displayError && heldBars.length > 0 && tab.displayBars.length > 0) throw new RangeError(displayError);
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
    ...(displayError ? { displayError } : {}),
  };
  const added = displayBars.length - tab.displayBars.length;
  const viewport = mode === 'older' && tab.displayBars.length > 0
    ? clampViewport(
        { startIndex: tab.viewport.startIndex + added, endIndex: tab.viewport.endIndex + added },
        displayBars.length,
        5,
        tab.futureMarginMode,
      )
    : createDefaultViewport(displayBars.length, tab.futureMarginMode);
  return {
    ...tab,
    ...drawingsOnBars(tab, displayBars),
    intraday,
    displayBars,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

/** How many pages a refresh reads back to meet the bars a chart holds. */
const MAX_REFRESH_PAGES = 8;

function isSameBar(left: OHLCBar, right: OHLCBar): boolean {
  return left.timestamp === right.timestamp && left.date === right.date
    && left.open === right.open && left.high === right.high && left.low === right.low && left.close === right.close
    && left.volume === right.volume && left.volumeFrom === right.volumeFrom && left.dayKey === right.dayKey && left.sessionKey === right.sessionKey
    && left.unfinished === right.unfinished
    && left.renkoComplete === right.renkoComplete && left.renkoBrickOrdinal === right.renkoBrickOrdinal;
}

/**
 * Where held Renko bricks go on into the ones just read, by the day of a brick and its number in it. A brick that is
 * held and read finished must be the same: a late trade can make the bricks of its day anew. With `goesOn`, bricks
 * that begin a new day go on behind the held ones.
 */
function meetingBrick(held: readonly OHLCBar[], read: readonly OHLCBar[], goesOn: boolean): number | null {
  const first = read[0];
  if (first?.dayKey === undefined || first.renkoBrickOrdinal === undefined) return null;
  const isBefore = (brick: OHLCBar) => (brick.dayKey === first.dayKey
    ? brick.renkoBrickOrdinal! < first.renkoBrickOrdinal!
    : (brick.dayKey ?? 0) < first.dayKey!);
  let meeting = held.length;
  while (meeting > 0 && !isBefore(held[meeting - 1])) meeting -= 1;
  const known = held[meeting];
  if (known && known.dayKey === first.dayKey && known.renkoBrickOrdinal === first.renkoBrickOrdinal) {
    const bothFinished = known.renkoComplete !== false && first.renkoComplete !== false;
    return !bothFinished || (known.open === first.open && known.close === first.close) ? meeting : null;
  }
  if (!goesOn || meeting < held.length || first.renkoBrickOrdinal !== 1) return null;
  // The brick that the day before did not finish is on no chart any more.
  return held[meeting - 1]?.renkoComplete === false ? meeting - 1 : meeting;
}

/**
 * UX-02: where the held bars go on into the bars just read: the index of the
 * held bar that the first read bar takes the place of. Null when they do not
 * meet. Several bars of a tick chart can begin in one millisecond. A page then
 * holds the newest of them, so they are counted. The opens must agree too: a
 * late trade cuts the tick and range bars of its day anew.
 */
function meetingIndex(held: readonly OHLCBar[], read: readonly OHLCBar[]): number | null {
  if (isRenkoBarSeries(read)) return meetingBrick(held, read, false);
  const start = read[0]?.timestamp;
  if (start === undefined) return null;
  let last = held.length - 1;
  while (last >= 0 && held[last].timestamp > start) last -= 1;
  if (last < 0 || held[last].timestamp !== start) return null;
  let first = last;
  while (first > 0 && held[first - 1].timestamp === start) first -= 1;
  let readCount = 0;
  while (readCount < read.length && read[readCount].timestamp === start) readCount += 1;
  const meeting = Math.max(first, last + 1 - readCount);
  return held[meeting].open === read[0].open ? meeting : null;
}

/** The index of the last bar that began at or before this time, or -1. */
function lastIndexAt(bars: readonly OHLCBar[], timestamp: number): number {
  let index = bars.length - 1;
  while (index >= 0 && bars[index].timestamp > timestamp) index -= 1;
  return index;
}

/**
 * UX-02: how far the view goes along when bars were added. A chart that shows
 * its newest bar follows the new ones, as before. Any other chart stays on the
 * bars it was on.
 */
function viewportShift(tab: ChartTabState, displayBars: readonly OHLCBar[]): number {
  const before = tab.displayBars;
  if (tab.viewport.endIndex > before.length - 1) return displayBars.length - before.length;
  const first = Math.max(0, Math.min(before.length - 1, Math.round(tab.viewport.startIndex)));
  if (displayBars[first]?.timestamp === before[first].timestamp) return 0;
  const now = lastIndexAt(displayBars, before[first].timestamp);
  return now < 0 ? 0 : now - first;
}

/**
 * UX-02: puts the newest bars, read again, on a tab that goes on showing its
 * chart. The older bars, the zoom, the place and the drawings stay. Returns
 * the same tab when nothing is new. `page` holds bars that meet the held ones,
 * or else all bars the chart is to have.
 */
export function applyIntradayRefreshToTab(tab: ChartTabState, key: string, page: IntradayChartPage): ChartTabState {
  const intraday = tab.intraday;
  if (!isCurrent(tab, key) || intraday?.key !== key || intraday.bars.length === 0 || page.bars.length === 0) return tab;
  return withNewestBars(tab, intraday, page, meetingIndex(intraday.bars, page.bars));
}

/** Time frames whose bars are counted, and do not begin at a time on the clock. */
const COUNTED_TIMEFRAME = /[tr]$/;

/**
 * Puts the newest bars of a running feed on a tab. They take the place of every held bar from the
 * time of the first one on. Returns the same tab when nothing is new.
 */
export function applyLiveBarsToTab(tab: ChartTabState, key: string, live: OHLCBar[]): ChartTabState {
  const intraday = tab.intraday;
  if (!isCurrent(tab, key) || !intraday || intraday.key !== key || intraday.bars.length === 0 || live.length === 0) return tab;
  const meeting = isRenkoBarSeries(live)
    ? meetingBrick(intraday.bars, live, true)
    : COUNTED_TIMEFRAME.test(tab.timeframe)
      ? meetingIndex(intraday.bars, live)
      : lastIndexAt(intraday.bars, live[0].timestamp! - 1) + 1;
  // Counted bars that do not meet are other ones now. The next save reads them again.
  if (meeting === null) return tab;
  const page = { bars: live, nextBefore: intraday.nextBefore, finestTimeFrame: intraday.finestTimeFrame };
  return withNewestBars(tab, intraday, page, meeting);
}

function withNewestBars(
  tab: ChartTabState,
  intraday: ChartTabIntradayState,
  page: IntradayChartPage,
  meeting: number | null,
): ChartTabState {
  const held = intraday.bars;
  const kept = meeting === null ? [] : held.slice(0, meeting);
  // A bar that did not change stays the same object, so a chart without news is not drawn again.
  const newest = meeting === null ? page.bars : keepFuturesVolume(held, meeting, page.bars);
  const read = newest.map((bar, index) => {
    const known = meeting === null ? undefined : held[meeting + index];
    return known && isSameBar(known, bar) ? known : bar;
  });
  const nextBefore = meeting === null ? page.nextBefore : intraday.nextBefore;
  const notes = intraday.notes ?? page.notes;
  const joined = [...kept, ...read];
  if (joined.length === held.length && joined.every((bar, index) => bar === held[index])) return tab;
  const bars = withPreviousDayCloses(markOlderBars(joined, nextBefore !== null), intraday.dailyCloses?.rows);
  const { displayBars, displayError } = tryDisplayBars(tab, bars);
  if (displayError && tab.displayBars.length > 0) throw new RangeError(displayError);
  const { displayError: _before, ...known } = intraday;
  return {
    ...tab,
    intraday: {
      ...known,
      ...(displayError ? { displayError } : {}),
      bars,
      nextBefore,
      finestTimeFrame: page.finestTimeFrame ?? intraday.finestTimeFrame,
      message: null,
      // An older page that is being read fits only behind the bars it was asked for.
      loadingOlder: meeting === null ? false : intraday.loadingOlder,
      ...(notes ? { notes } : {}),
    },
    ...withDisplayBars(tab, displayBars),
  };
}

/** What changes with the bars that a chart shows, when only the newest of them are other ones. */
function withDisplayBars(tab: ChartTabState, displayBars: OHLCBar[]) {
  const shift = viewportShift(tab, displayBars);
  const viewport = tab.displayBars.length === 0 ? createDefaultViewport(displayBars.length, tab.futureMarginMode) : clampViewport(
    { startIndex: tab.viewport.startIndex + shift, endIndex: tab.viewport.endIndex + shift },
    displayBars.length,
    5,
    tab.futureMarginMode,
  );
  // A price that only moves the newest bar moves no drawing, and leaves the bar under the pointer.
  const sameTimes = displayBars.length === tab.displayBars.length
    && displayBars.every((bar, index) => bar.timestamp === tab.displayBars[index].timestamp);
  const hovered = sameTimes && tab.hoverBar ? tab.displayBars.indexOf(tab.hoverBar) : -1;
  return {
    ...(sameTimes ? {} : drawingsOnBars(tab, displayBars)),
    displayBars,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: hovered < 0 ? null : displayBars[hovered],
  };
}

/** After the end of a feed no bar changes any more, and the bricks of the last one are finished. */
function withoutLivePrices(tab: ChartTabState): ChartTabState {
  let next = tab;
  const { liveDay, intraday } = tab;
  if (liveDay && !liveDay.isOver) {
    // The last save has the day of a symbol without a daily file of its own. That of the others stays on the chart.
    next = { ...next, liveDay: liveDay.bar.hasDailyFile ? { ...liveDay, isOver: true } : null };
  }
  const last = intraday?.bars[intraday.bars.length - 1];
  if (intraday && last?.unfinished) {
    const { unfinished: _mark, ...finished } = last;
    next = { ...next, intraday: { ...intraday, bars: [...intraday.bars.slice(0, -1), finished] } };
  }
  if (next === tab || (next.liveDay === null && !isIntradayChartTimeframe(tab.timeframe))) return next;
  if (isIntradayChartTimeframe(tab.timeframe) && next.intraday) {
    return { ...next, ...withDisplayBars(tab, tryDisplayBars(tab, chartSourceBars(next, tab.timeframe)).displayBars) };
  }
  const displayBars = buildChartDisplayBars(
    chartSourceBars(next, tab.timeframe), tab.timeframe, tab.chartType, tab.renkoBrickSize, tab.renkoSettings,
    weekStartsOnForExchange(tab.instrument?.exchange),
  );
  return { ...next, ...withDisplayBars(tab, displayBars) };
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
  if (!isCurrent(tab, key)) return withoutDroppedRead(tab, key);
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
      // An older page that cannot be read is not asked for again until the user goes further back.
      ...(held?.loadingOlder ? { olderFailedAt: tab.viewport.startIndex } : {}),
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
  return tab.intraday?.key !== intradayKeyOfChart(tab);
}

/** True when the tab is on an intraday time frame and shows bars of it. */
function showsLoadedIntradayBars(tab: ChartTabState): boolean {
  const intraday = tab.intraday;
  return !!intraday && intraday.status === 'ready' && intraday.bars.length > 0 && isCurrent(tab, intraday.key);
}

/** Drops the intraday bars of a tab, so that a chart on an intraday time frame reads them from the start. */
function withoutIntradayBars(tab: ChartTabState): ChartTabState {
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
}

/** UX-01: true when the tab's intraday bars were not compared with the daily bars it holds now. */
export function needsIntradayDailyCloses(tab: ChartTabState): boolean {
  const intraday = tab.intraday;
  if (!tab.instrument || !intraday || !isIntradayChartTimeframe(tab.timeframe)) return false;
  if (intraday.key !== intradayKeyOfChart(tab)) return false;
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
  return { ...next, displayBars: tryDisplayBars(tab, bars).displayBars };
}

/** True when the view is near the oldest bar held and the backend has older ones. */
export function wantsOlderIntradayBars(tab: ChartTabState): boolean {
  const intraday = tab.intraday;
  if (!tab.instrument || !intraday || !isIntradayChartTimeframe(tab.timeframe)) return false;
  if (intraday.key !== intradayKeyOfChart(tab)) return false;
  if (intraday.status !== 'ready' || intraday.loadingOlder || intraday.nextBefore === null) return false;
  if (intraday.bars.length >= MAX_INTRADAY_CHART_BARS) return false;
  if (intraday.olderFailedAt !== undefined && tab.viewport.startIndex >= intraday.olderFailedAt) return false;
  if (tab.chartType === 'renko') {
    // More bars would not mend a chart whose bricks cannot be made.
    if (intraday.displayError) return false;
    if (renkoNeedsOlderBars(intraday.bars, normalizeRenkoSettings(tab.renkoSettings, tab.renkoBrickSize))) return true;
  }
  const span = Math.max(1, tab.viewport.endIndex - tab.viewport.startIndex);
  return tab.viewport.startIndex < Math.max(50, span);
}

/**
 * The line an intraday chart shows in place of bars: that it is loading, why
 * it is empty, or what went wrong. Null when the chart has bars or is not on
 * an intraday time frame.
 */
export function intradayChartNotice(
  tab: (KeyOfChart & Pick<ChartTabState, 'intraday'> & Partial<Pick<ChartTabState, 'displayBars'>>) | null | undefined,
): string | null {
  if (!tab || !tab.instrument || !isIntradayChartTimeframe(tab.timeframe)) return null;
  const intraday = tab.intraday;
  if (!intraday || intraday.key !== intradayKeyOfChart(tab) || intraday.status === 'loading') {
    return `Loading ${tab.timeframe} bars for ${tab.instrument.symbol}...`;
  }
  if (intraday.bars.length > 0) {
    if (tab.chartType !== 'renko' || tab.displayBars?.length !== 0) return null;
    return intraday.displayError ?? 'The price has not finished a Renko brick here yet. A smaller box size shows more.';
  }
  return intraday.message ?? emptyIntradayMessage(tab.instrument.symbol, tab.timeframe, intraday.finestTimeFrame);
}

/** True when the read of an intraday chart worked, and found nothing at all stored for the symbol. */
export function intradayChartHasNothingStored(
  tab: (KeyOfChart & Pick<ChartTabState, 'intraday'>) | null | undefined,
): boolean {
  const intraday = tab?.intraday;
  return intraday?.status === 'ready' && intraday.finestTimeFrame === null
    && intradayChartNotice(tab) !== null;
}

/** True when an import can fill the empty chart: the symbol has no intraday data, or no ticks for a chart built from trades. */
export function intradayChartNeedsImport(
  tab: (KeyOfChart & Pick<ChartTabState, 'intraday'>) | null | undefined,
): boolean {
  const intraday = tab?.intraday;
  if (!tab || !intraday || intraday.status !== 'ready' || intradayChartNotice(tab) === null) return false;
  if (intraday.finestTimeFrame === null) return true;
  return needsFinerData(tab.timeframe, intraday.finestTimeFrame);
}

interface IntradayControllerDeps {
  getApi: () => (Pick<DesktopApi, 'getIntradayHistory'> & Partial<Pick<DesktopApi, 'getEodData' | 'getLiveChartBars' | 'getLiveDayBar' | 'getSymbolManager'>>) | null;
  getState: () => Pick<ChartStoreState, 'chartTabs'> & Partial<Pick<ChartStoreState, 'snapshot'>>;
  setState: (updater: (state: ChartStoreState) => Partial<ChartStoreState>) => void;
  /** How bars of this exchange name are shown: the chart clock and the Intraday settings. */
  getView?: (exchange: string) => IntradayChartView;
  /** Resolves once the settings `getView` reads are the open database's. */
  whenViewReady?: () => Promise<void>;
  /**
   * UX-26: the first read of a chart found that its symbol has no data fine enough for the time
   * frame, so an import would be needed to fill it. The store then shows the daily chart.
   */
  onNoDataForTimeframe?: (tabId: string) => void;
  /** UX-26: the ids of the charts on screen. Every chart counts as on screen when absent. */
  getShownTabIds?: () => ReadonlySet<string>;
  /** Whether the chart of an index shows the volume of its nearest future. It does not when this is absent. */
  usesFuturesVolume?: () => boolean;
  /** Runs a change that only takes in live prices, so that it does not count as one of the workspace. */
  whileLive?: (apply: () => void) => void;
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

/** A chart with more bars takes in live prices once a second: its indicators are worked out anew each time. */
const MANY_LIVE_BARS = 5_000;
const LIVE_BARS_ARE_NEW_MS = 1_500;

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
  const indexFutures = createIndexFuturesList(deps.getApi, () => deps.getState().snapshot?.activeDatabasePath ?? null);
  /** Bricks made of every price have times of their own, which no bar of a future shares. */
  const takesFuturesVolume = (instrument: InstrumentKey, timeframe: string, renko: IntradayRenkoInput | null) =>
    renko === null && canTakeFuturesVolume(instrument, timeframe) && deps.usesFuturesVolume?.() === true;

  /** A page of stored bars, for an index with the volume of its futures. */
  const readPage: typeof readIntradayChartPage = async (api, instrument, timeframe, before, view, options = {}) => {
    const page = await readIntradayChartPage(api, instrument, timeframe, before, view, options);
    if (page.bars.length === 0 || !takesFuturesVolume(instrument, timeframe, options.renko ?? null)) return page;
    const bars = await withStoredFuturesVolume(api, await indexFutures.of(instrument), timeframe, page.bars);
    // The switch can have been turned off meanwhile.
    return takesFuturesVolume(instrument, timeframe, options.renko ?? null) ? { ...page, bars } : page;
  };

  /** Counts reloads. A page read before a reload was shown another way, or is of older data, and is dropped. */
  let generation = 0;
  let compareGeneration = 0;
  const inFlightCompare = new Set<string>();

  const clearTabCompareIntraday = (tab: ChartTabState, symbols?: ReadonlySet<string>): ChartTabState => {
    if (!tab.compareOverlays?.length) return tab;
    let changed = false;
    const compareOverlays = tab.compareOverlays.map((overlay) => {
      if (!overlay.intraday) return overlay;
      if (symbols && !symbols.has(`${overlay.instrument.exchange}:${overlay.instrument.symbol}`.toUpperCase())) {
        return overlay;
      }
      changed = true;
      return applyCompareOverlayIntraday(
        overlay,
        null,
        tab.timeframe,
        tab.chartType,
        tab.renkoBrickSize,
        tab.renkoSettings,
      );
    });
    return changed ? { ...tab, compareOverlays } : tab;
  };

  const syncCompareIntradayBars = async (tabId: string): Promise<void> => {
    const api = deps.getApi();
    const tab = findTab(tabId);
    if (!api || !tab || !tab.compareOverlays?.length) return;
    const window = compareIntradayWindowForTab(tab);
    if (!window) return;
    const databasePath = deps.getState().snapshot?.activeDatabasePath ?? null;
    const startedIn = generation;
    const startedCompareIn = compareGeneration;
    const timeframe = tab.timeframe;

    const tasks = tab.compareOverlays.map(async (overlay) => {
      const key = compareIntradayKey(overlay.instrument, timeframe, window);
      if (overlay.intraday?.key === key) return;
      const flightKey = `${tabId}::${overlay.id}::${key}`;
      if (inFlightCompare.has(flightKey)) return;
      inFlightCompare.add(flightKey);
      try {
        if (deps.whenViewReady) {
          await deps.whenViewReady();
          if (startedIn !== generation || startedCompareIn !== compareGeneration) return;
        }
        const view = deps.getView?.(overlay.instrument.exchange);
        const bars = await readIntradayBarsInRange(api, overlay.instrument, timeframe, window.fromUs, window.toUs, view);
        if (
          startedIn !== generation
          || startedCompareIn !== compareGeneration
          || (deps.getState().snapshot?.activeDatabasePath ?? null) !== databasePath
        ) {
          return;
        }
        updateTab(tabId, (current) => {
          if (current.timeframe !== timeframe || !current.compareOverlays?.length) return current;
          const curWindow = compareIntradayWindowForTab(current);
          if (!curWindow || compareIntradayKey(overlay.instrument, current.timeframe, curWindow) !== key) return current;
          let changed = false;
          const compareOverlays = current.compareOverlays.map((item) => {
            if (item.id !== overlay.id) return item;
            changed = true;
            return applyCompareOverlayIntraday(
              item,
              { key, timeframe, fromUs: window.fromUs, toUs: window.toUs, status: 'ready', bars },
              current.timeframe,
              current.chartType,
              current.renkoBrickSize,
              current.renkoSettings,
            );
          });
          return changed ? { ...current, compareOverlays } : current;
        });
      } catch (error) {
        if (
          startedIn !== generation
          || startedCompareIn !== compareGeneration
          || (deps.getState().snapshot?.activeDatabasePath ?? null) !== databasePath
        ) {
          return;
        }
        const message = intradayReadErrorText(error);
        updateTab(tabId, (current) => {
          if (current.timeframe !== timeframe || !current.compareOverlays?.length) return current;
          const curWindow = compareIntradayWindowForTab(current);
          if (!curWindow || compareIntradayKey(overlay.instrument, current.timeframe, curWindow) !== key) return current;
          let changed = false;
          const compareOverlays = current.compareOverlays.map((item) => {
            if (item.id !== overlay.id) return item;
            changed = true;
            return applyCompareOverlayIntraday(
              item,
              { key, timeframe, fromUs: window.fromUs, toUs: window.toUs, status: 'error', bars: [], message },
              current.timeframe,
              current.chartType,
              current.renkoBrickSize,
              current.renkoSettings,
            );
          });
          return changed ? { ...current, compareOverlays } : current;
        });
      } finally {
        inFlightCompare.delete(flightKey);
      }
    });

    await Promise.all(tasks);
  };

  const load = async (tabId: string, mode: 'first' | 'older'): Promise<void> => {
    const api = deps.getApi();
    const tab = findTab(tabId);
    if (!api || !tab || !tab.instrument) return;
    if (mode === 'first' ? !needsIntradayLoad(tab) : !wantsOlderIntradayBars(tab)) return;
    const instrument = tab.instrument;
    const timeframe = tab.timeframe;
    const renko = renkoFromEveryPrice(tab, timeframe);
    const key = intradayChartKey(instrument, timeframe, renko);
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
      const page = await readPage(api, instrument, timeframe, before, view, { renko, feedRuns });
      if (startedIn !== generation) return;
      updateTab(tabId, (current) => {
        // An older page only fits the bars it was read behind.
        if (mode === 'older' && current.intraday?.nextBefore !== before) return current;
        return withLiveBars(applyIntradayPageToTab(current, key, page, mode), key);
      });
      if (mode === 'first' && intradayChartNeedsImport(findTab(tabId))) deps.onNoDataForTimeframe?.(tabId);
    } catch (error) {
      if (startedIn !== generation) return;
      updateTab(tabId, (current) => applyIntradayErrorToTab(current, key, intradayReadErrorText(error)));
    } finally {
      // A feed saved while the first bars were read: they may lack its newest ticks.
      if (mode === 'first' && refreshAfterLoad.delete(tabId)) void refresh(tabId);
    }
  };

  /** Tabs whose newest bars are being read. True when a feed saved again meanwhile. */
  const refreshing = new Map<string, boolean>();
  const refreshAfterLoad = new Set<string>();

  /** UX-02: reads the newest bars of a tab back to the ones it holds and joins them, while the chart stays on screen. */
  const refresh = async (tabId: string): Promise<void> => {
    if (refreshing.has(tabId)) {
      refreshing.set(tabId, true);
      return;
    }
    refreshing.set(tabId, false);
    try {
      do {
        refreshing.set(tabId, false);
        await readNewestBars(tabId);
      } while (refreshing.get(tabId));
    } catch {
      // The chart keeps its bars. The next save of the feed reads them again.
    } finally {
      refreshing.delete(tabId);
    }
  };

  const readNewestBars = async (tabId: string): Promise<void> => {
    const api = deps.getApi();
    const tab = findTab(tabId);
    if (!api || !tab?.instrument || !showsLoadedIntradayBars(tab)) return;
    const { instrument, timeframe } = tab;
    const renko = renkoFromEveryPrice(tab, timeframe);
    const key = intradayChartKey(instrument, timeframe, renko);
    const startedIn = generation;
    const view = deps.getView?.(instrument.exchange);
    let page: IntradayChartPage = { bars: [], nextBefore: null, finestTimeFrame: null };
    for (let read = 0; read < MAX_REFRESH_PAGES; read += 1) {
      const older = await readPage(api, instrument, timeframe, page.nextBefore, view, { renko, feedRuns });
      const current = findTab(tabId);
      if (startedIn !== generation || !current || !isCurrent(current, key) || current.intraday?.key !== key) return;
      const notes = joinIntradayChartNotes(page.notes, older.notes);
      page = {
        bars: [...older.bars, ...page.bars],
        nextBefore: older.nextBefore,
        finestTimeFrame: page.finestTimeFrame ?? older.finestTimeFrame,
        ...(notes ? { notes } : {}),
      };
      if (page.nextBefore === null || meetingIndex(current.intraday.bars, page.bars) !== null) break;
    }
    updateTab(tabId, (current) => withLiveBars(applyIntradayRefreshToTab(current, key, page), key));
  };

  /** UX-26: charts that were not on screen when a feed saved. They read their newest bars when they are shown. */
  const markedForRefresh = new Set<string>();

  const takeInNewestBars = (tabId: string) => {
    const tab = findTab(tabId);
    if (!tab?.intraday) return;
    if (showsLoadedIntradayBars(tab)) void refresh(tabId);
    else if (tab.intraday.status === 'loading' && isCurrent(tab, tab.intraday.key)) refreshAfterLoad.add(tabId);
    else updateTab(tabId, withoutIntradayBars);
  };

  /** True from the first price that charts take in until the feed ends. */
  let feedRuns = false;
  /** The last answer about live bars, by tab. */
  const liveBars = new Map<string, { key: string; bars: OHLCBar[]; at: number }>();
  /** When a chart was last asked for, and whether the answer is still out. */
  const following = new Map<string, { at: number; asking: boolean }>();

  /** The stored bars were read just now, and may lack the newest prices. An older answer could lack stored ones. */
  const withLiveBars = (tab: ChartTabState, key: string): ChartTabState => {
    const live = liveBars.get(tab.id);
    return live && live.key === key && Date.now() - live.at < LIVE_BARS_ARE_NEW_MS
      ? applyLiveBarsToTab(tab, key, live.bars)
      : tab;
  };

  const followLive = async (tab: ChartTabState, isReplay: boolean): Promise<void> => {
    const api = deps.getApi();
    const databasePath = deps.getState().snapshot?.activeDatabasePath;
    if (!tab.instrument || !databasePath || typeof api?.getLiveChartBars !== 'function') return;
    // While a chart reads what was saved, its older bars can have a hole.
    if (!showsLoadedIntradayBars(tab) || refreshing.has(tab.id) || markedForRefresh.has(tab.id)) return;
    const last = following.get(tab.id);
    const pause = tab.displayBars.length > MANY_LIVE_BARS ? 1_000 : 0;
    if (last && (last.asking || Date.now() - last.at < pause)) return;
    const mine = { at: Date.now(), asking: true };
    following.set(tab.id, mine);
    const { id, instrument, timeframe } = tab;
    const renko = renkoFromEveryPrice(tab, timeframe);
    const key = intradayChartKey(instrument, timeframe, renko);
    const startedIn = generation;
    const futures = takesFuturesVolume(instrument, timeframe, renko) ? indexFutures.known(instrument) : [];
    const future = liveFutureOf(futures, tab.intraday?.bars ?? []);
    try {
      const [result, ofFuture] = await Promise.all([
        api.getLiveChartBars({
          databasePath, exchange: instrument.exchange, symbol: instrument.symbol, timeFrame: timeframe,
          ...(renko ? { renko } : {}),
        }),
        // Without an answer the bars keep the volume that the chart has for them.
        future
          ? api.getLiveChartBars({ databasePath, exchange: future.exchange, symbol: future.symbol, timeFrame: timeframe }).catch(() => null)
          : null,
      ]);
      if (!result || startedIn !== generation || following.get(id) !== mine) return;
      const mark = createIntradayBarMarker(deps.getView?.(instrument.exchange) ?? DEFAULT_INTRADAY_CHART_VIEW);
      // The time of a replay is not that of the clock, and a counted bar has no time to be over.
      const ownBars = toChartBars(result, mark, { feedRuns: true, untilNext: isReplay || COUNTED_TIMEFRAME.test(timeframe) });
      const current = findTab(id);
      const held = current?.intraday?.key === key ? current.intraday.bars : [];
      // The switch can have been turned off while the answer was out.
      const bars = future && ofFuture && takesFuturesVolume(instrument, timeframe, renko)
        ? withLiveFuturesVolume(ownBars, held, futures, future, ofFuture.bars)
        : ownBars;
      liveBars.set(id, { key, bars, at: Date.now() });
      if (!current || refreshing.has(id) || markedForRefresh.has(id)) return;
      const apply = () => updateTab(id, (now) => applyLiveBarsToTab(now, key, bars));
      if (deps.whileLive) deps.whileLive(apply);
      else apply();
    } catch {
      // The chart goes on once a minute, with each save.
    } finally {
      mine.asking = false;
    }
  };

  /** The bar of today, for a daily or longer chart. */
  const followLiveDay = async (tab: ChartTabState): Promise<void> => {
    const api = deps.getApi();
    const databasePath = deps.getState().snapshot?.activeDatabasePath;
    if (!tab.instrument || tab.rawBars.length === 0 || !databasePath || typeof api?.getLiveDayBar !== 'function') return;
    const last = following.get(tab.id);
    const pause = tab.rawBars.length > MANY_LIVE_BARS ? 1_000 : 0;
    if (last && (last.asking || Date.now() - last.at < pause)) return;
    const mine = { at: Date.now(), asking: true };
    following.set(tab.id, mine);
    const { exchange, symbol } = tab.instrument;
    try {
      const bar = await api.getLiveDayBar({ databasePath, exchange, symbol });
      if (!bar || following.get(tab.id) !== mine || deps.getState().snapshot?.activeDatabasePath !== databasePath) return;
      const apply = () => updateTab(tab.id, (now) => applyLiveDayToTab(now, `${exchange}:${symbol}`, bar));
      if (deps.whileLive) deps.whileLive(apply);
      else apply();
    } catch {
      // The chart goes on once a minute, with each save.
    } finally {
      mine.asking = false;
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
    syncCompareIntradayBars,
    /** After an import or a change of settings: open intraday charts drop their bars and read again. */
    reloadIntradayCharts: (symbols?: ReadonlySet<string>) => {
      // A future can be new in the database.
      indexFutures.forget();
      if (symbols) {
        const named = [...symbols].map((name) => {
          const [exchange, ...symbol] = name.split(':');
          return { exchange, symbol: symbol.join(':') };
        });
        // Only these charts, and that of an index with the volume of one of them. A read of another one goes on.
        const isMeant = ({ instrument }: ChartTabState) => instrument !== null
          && (symbols.has(`${instrument.exchange}:${instrument.symbol}`.toUpperCase())
            || (deps.usesFuturesVolume?.() === true && named.some((one) => asFutureOf(instrument, one) !== null)));
        const hasCompareMatch = deps.getState().chartTabs.some((tab) =>
          (tab.compareOverlays ?? []).some((overlay) =>
            symbols.has(`${overlay.instrument.exchange}:${overlay.instrument.symbol}`.toUpperCase()),
          ),
        );
        if (hasCompareMatch) {
          compareGeneration += 1;
          inFlightCompare.clear();
        }
        /** Live bars of before the switch was turned off. On the chart, their volume would be kept from then on. */
        const haveUnwantedVolume = (tabId: string) => deps.usesFuturesVolume?.() !== true
          && liveBars.get(tabId)?.bars.some(({ volumeFrom }) => volumeFrom !== undefined) === true;
        // Live bricks of before have other numbers than those that are read now. Nor does an answer under way count.
        for (const tab of deps.getState().chartTabs) {
          if (!isMeant(tab) || !(renkoFromEveryPrice(tab, tab.timeframe) || haveUnwantedVolume(tab.id))) continue;
          liveBars.delete(tab.id);
          following.delete(tab.id);
        }
        deps.setState((state) => {
          let changed = false;
          const chartTabs = state.chartTabs.map((tab) => {
            const withoutPrimary = isMeant(tab) ? withoutIntradayBars(tab) : tab;
            const next = clearTabCompareIntraday(withoutPrimary, symbols);
            if (next !== tab) changed = true;
            return next;
          });
          return changed ? { chartTabs } : {};
        });
        return;
      }
      generation += 1;
      compareGeneration += 1;
      inFlightCompare.clear();
      // Every chart reads from the start, so no chart has newest bars to take in.
      markedForRefresh.clear();
      deps.setState((state) => {
        if (!state.chartTabs.some((tab) => tab.intraday || (tab.compareOverlays ?? []).some((overlay) => overlay.intraday))) {
          return {};
        }
        return {
          chartTabs: state.chartTabs.map((tab) => clearTabCompareIntraday(withoutIntradayBars(tab))),
        };
      });
    },
    /**
     * UX-02: after a feed saved its newest ticks. A chart that shows intraday
     * bars takes in the new ones and stays where it is. A chart that has none
     * yet reads them from the start.
     */
    refreshIntradayCharts: () => {
      // UX-26: a chart in a tab that is not shown reads nothing now. It is marked instead.
      const shown = deps.getShownTabIds?.() ?? null;
      for (const { id } of deps.getState().chartTabs) {
        if (!findTab(id)?.intraday) continue;
        if (shown && !shown.has(id)) markedForRefresh.add(id);
        else takeInNewestBars(id);
      }
    },
    /** A feed runs: the charts on screen take in its newest prices. */
    followLiveCharts: (isReplay = false) => {
      feedRuns = true;
      const shown = deps.getShownTabIds?.() ?? null;
      for (const tab of deps.getState().chartTabs) {
        if (shown && !shown.has(tab.id)) continue;
        if (!isIntradayChartTimeframe(tab.timeframe)) void followLiveDay(tab);
        else if (tab.intraday) void followLive(tab, isReplay);
      }
    },
    endLiveCharts: () => {
      feedRuns = false;
      deps.setState((state) => {
        const chartTabs = state.chartTabs.map(withoutLivePrices);
        return chartTabs.some((tab, index) => tab !== state.chartTabs[index]) ? { chartTabs } : {};
      });
      liveBars.clear();
      following.clear();
    },
    /** UX-26: a marked chart came on screen: it takes in what the feed saved meanwhile. */
    refreshMarkedIntradayChart: (tabId: string) => {
      if (markedForRefresh.delete(tabId)) takeInNewestBars(tabId);
    },
  };
}
