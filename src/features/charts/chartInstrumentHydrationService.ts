import {
  createDefaultViewport,
  isViewportMeaningful,
  toBar,
} from '@/features/charts/chartDataUtils';
import { buildChartDisplayBars } from '@/features/charts/chartTypeTransformService';
import { intradayBarsForChart, withLiveDay } from '@/features/charts/chartIntradayBarsService';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { weekStartsOnForExchange } from '@/features/intraday/intradayViewSettings';
import { beginChartDataRead, chartReadKey, invalidateChartRequests } from '@/features/charts/chartLoadGuard';
import { ChartDataRequestSupersededError } from '@/platform/chartRequestErrors';
import {
  filterCompareOverlaysForBaseInstrument,
  hydrateCompareOverlays,
} from '@/features/charts/compareOverlayService';
import { clampViewport, getAllowedFutureBars } from '@/engine/ScaleManager';
import type {
  ChartCompareOverlay,
  ChartMarkerEvent,
  FutureMarginMode,
  Viewport,
} from '@/engine/types';
import type {
  DesktopApi,
  EodDataResult,
  InstrumentKey,
  InstrumentSummary,
} from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { isSamePriceMode, type PriceMode } from '@/features/charts/chartTabWorkspaceService';
import {
  priceFactorsOfResult,
  readPriceFactors,
  withDrawingsOnPrices,
  type ScaledEodResult,
} from '@/features/charts/chartDrawingPrices';
import {
  activateInstrumentDrawingScope,
  bindLoadedInstrumentDrawingScope,
  getDrawingScopeKey,
} from '@/features/charts/drawingScopeService';
import { drawingsForChart, followSymbolName } from '@/features/drawings/symbolDrawings';

export interface HydratedChartTabPayload {
  result: ScaledEodResult;
  compareOverlays: ChartCompareOverlay[];
}

export interface InstrumentDataCache {
  read: (
    databasePath: string | null,
    instrument: InstrumentKey,
    adjusted: boolean,
    includeDividendAdjustments: boolean,
    includeRightsAdjustments: boolean,
    resolveIdentity?: boolean,
  ) => EodDataResult | null;
  write: (
    databasePath: string | null,
    requestedInstrument: InstrumentKey,
    result: EodDataResult,
    resolveIdentity?: boolean,
  ) => void;
  clear: () => void;
  getGeneration?: () => number;
  /** Smooth UI C1: last `maxCount` closes cached for a symbol in this price mode, or [] (never fetches). */
  peekLatestCloses?: (exchange: string, symbol: string, maxCount: number, mode: PriceMode) => number[];
  /** UX-22: the day of the last bar that `peekLatestCloses` gives, or null. */
  peekLatestBarDate?: (exchange: string, symbol: string, mode: PriceMode) => string | null;
}

interface LoadInstrumentResultInput {
  api: DesktopApi;
  databasePath: string | null;
  instrument: InstrumentKey;
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  instrumentDataCache: InstrumentDataCache;
  forceReload?: boolean;
  resolveIdentity?: boolean;
}

interface HydrateChartTabPayloadInput {
  api: DesktopApi;
  databasePath: string | null;
  tab: ChartTabState;
  targetInstrument: InstrumentKey;
  adjusted: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  instrumentDataCache: InstrumentDataCache;
  forceReload?: boolean;
}

function buildInstrumentDataCacheKey(
  databasePath: string,
  instrument: InstrumentKey,
  adjusted: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
  resolveIdentity = true,
): string {
  return chartReadKey(databasePath, instrument, adjusted, includeDividendAdjustments, includeRightsAdjustments, resolveIdentity);
}

export const MAX_INSTRUMENT_DATA_CACHE_ENTRIES = 48;

export function createInstrumentDataCache(
  maxEntries = MAX_INSTRUMENT_DATA_CACHE_ENTRIES,
): InstrumentDataCache {
  const limit = Math.max(1, Math.floor(maxEntries));
  const instrumentDataCache = new Map<string, EodDataResult>();
  let generation = 0;

  const setBounded = (key: string, value: EodDataResult) => {
    if (instrumentDataCache.has(key)) {
      instrumentDataCache.delete(key);
    } else {
      while (instrumentDataCache.size >= limit) {
        const oldestKey = instrumentDataCache.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        instrumentDataCache.delete(oldestKey);
      }
    }
    instrumentDataCache.set(key, value);
  };

  /** The bars of the newest entry for the symbol in the wanted price mode. Read-only: no fetch, no change of LRU recency. */
  const peekLatestBars = (exchange: string, symbol: string, mode: PriceMode): EodDataResult['bars'] => {
    const wantedSymbol = symbol.trim().toUpperCase();
    const wantedExchange = exchange.trim().toUpperCase();
    if (!wantedSymbol) {
      return [];
    }
    const entries = Array.from(instrumentDataCache.values());
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      const entrySymbol = (entry.instrument?.symbol ?? entry.requestedSymbol ?? '').toUpperCase();
      const entryExchange = (entry.instrument?.exchange ?? entry.requestedExchange ?? '').toUpperCase();
      if (
        entrySymbol !== wantedSymbol
        || entryExchange !== wantedExchange
        || entry.bars.length === 0
        || !isSamePriceMode(entry, mode)
      ) {
        continue;
      }
      return entry.bars;
    }
    return [];
  };

  const cache: InstrumentDataCache = {
    read: (databasePath, instrument, adjusted, includeDividendAdjustments, includeRightsAdjustments, resolveIdentity) => {
      if (!databasePath) {
        return null;
      }

      const key = buildInstrumentDataCacheKey(
        databasePath,
        instrument,
        adjusted,
        includeDividendAdjustments,
        includeRightsAdjustments,
        resolveIdentity,
      );
      const cached = instrumentDataCache.get(key);
      if (!cached) {
        return null;
      }

      // AUD-D-01: refresh LRU recency on hit.
      instrumentDataCache.delete(key);
      instrumentDataCache.set(key, cached);
      return cached;
    },
    write: (databasePath, requestedInstrument, result, resolveIdentity) => {
      if (!databasePath) {
        return;
      }

      setBounded(
        buildInstrumentDataCacheKey(
          databasePath,
          requestedInstrument,
          result.adjusted,
          result.includeDividendAdjustments,
          result.includeRightsAdjustments,
          resolveIdentity,
        ),
        result,
      );

      if (result.instrument && resolveIdentity !== false) {
        // Cache by the resolved instrument as well so future loads hit even when the
        // requested symbol was an alias or otherwise canonicalized by the backend.
        setBounded(
          buildInstrumentDataCacheKey(
            databasePath,
            { symbol: result.instrument.symbol, exchange: result.instrument.exchange },
            result.adjusted,
            result.includeDividendAdjustments,
            result.includeRightsAdjustments,
            resolveIdentity,
          ),
          result,
        );
      }
    },
    clear: () => {
      generation += 1;
      invalidateChartRequests(cache);
      instrumentDataCache.clear();
    },
    getGeneration: () => generation,
    peekLatestCloses: (exchange, symbol, maxCount, mode) => {
      const limitCount = Math.max(0, Math.floor(maxCount));
      if (limitCount === 0) {
        return [];
      }
      return peekLatestBars(exchange, symbol, mode).slice(-limitCount).map((bar) => bar.close);
    },
    peekLatestBarDate: (exchange, symbol, mode) => peekLatestBars(exchange, symbol, mode).at(-1)?.date ?? null,
  };
  return cache;
}

/** The view on other bars: as wide as before, and as far from the newest bar when the number of bars before is given. */
export function normalizePersistedViewport(
  viewport: Viewport,
  totalBars: number,
  futureMarginMode: FutureMarginMode,
  previousTotalBars?: number,
): Viewport {
  if (totalBars <= 0) {
    return { startIndex: 0, endIndex: 0 };
  }

  if (!isViewportMeaningful(viewport) || (viewport.startIndex === 0 && viewport.endIndex === 0)) {
    return createDefaultViewport(totalBars, futureMarginMode);
  }

  const span = Math.max(Math.round(viewport.endIndex - viewport.startIndex), 5);
  const futureBars = getAllowedFutureBars(span, futureMarginMode);

  if (typeof previousTotalBars === 'number' && previousTotalBars > 0) {
    const prevFutureBars = getAllowedFutureBars(span, futureMarginMode);
    const rightOffset = Math.max(0, (previousTotalBars + prevFutureBars) - viewport.endIndex);
    const endIndex = Math.max(span, (totalBars + futureBars) - rightOffset);
    return clampViewport(
      {
        startIndex: endIndex - span,
        endIndex,
      },
      totalBars,
      5,
      futureMarginMode,
    );
  }

  const endIndex = totalBars + futureBars;
  return clampViewport(
    {
      startIndex: Math.max(0, endIndex - span),
      endIndex,
    },
    totalBars,
    5,
    futureMarginMode,
  );
}

function showsIntradayBarsOf(tab: ChartTabState, ...instruments: InstrumentKey[]): boolean {
  const shown = tab.instrument;
  return shown !== null
    && instruments.every((item) => item.symbol === shown.symbol && item.exchange === shown.exchange)
    && isIntradayChartTimeframe(tab.timeframe)
    && intradayBarsForChart(tab.intraday, shown, tab.timeframe, tab).length > 0;
}

export function applyEodResultToTab(
  tab: ChartTabState,
  requestedInstrument: InstrumentKey,
  result: ScaledEodResult,
  preserveViewport: boolean,
  previousViewport?: Viewport,
): ChartTabState {
  const resolvedInstrument = result.instrument
    ? { symbol: result.instrument.symbol, exchange: result.instrument.exchange }
    : requestedInstrument;
  const rawBars = result.bars.map(toBar);
  // UX-02: an intraday chart does not show the daily bars. When they are read
  // again for the same symbol, as after each save of a live feed, the chart
  // itself stays as it is.
  if (preserveViewport && showsIntradayBarsOf(tab, requestedInstrument, resolvedInstrument)) {
    return {
      ...tab,
      instrumentMeta: result.instrument ?? tab.instrumentMeta,
      requestedInstrument,
      rawBars,
      events: result.events.map(toChartEvent),
      compareOverlays: filterCompareOverlaysForBaseInstrument(tab.compareOverlays, resolvedInstrument),
      loadedAdjusted: result.adjusted,
      brokerDays: result.builtDaily?.brokerDays ?? null,
      loadedDividendAdjusted: result.includeDividendAdjustments,
      loadedRightsAdjusted: result.includeRightsAdjustments,
      priceFactors: priceFactorsOfResult(result),
    };
  }
  // IEOD-01 I6: on an intraday time frame the chart draws the tab's intraday
  // bars for this symbol, or nothing until they are read. The daily history
  // is kept as it is for the day and longer time frames.
  const displayBars = buildChartDisplayBars(
    isIntradayChartTimeframe(tab.timeframe)
      // Bars that give no bricks stay as they are, and the chart says why.
      ? (tab.intraday?.displayError ? [] : intradayBarsForChart(tab.intraday, resolvedInstrument, tab.timeframe, tab))
      : withLiveDay(rawBars, tab.liveDay, resolvedInstrument),
    tab.timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
    weekStartsOnForExchange(resolvedInstrument?.exchange),
  );
  const compareOverlays = filterCompareOverlaysForBaseInstrument(tab.compareOverlays, resolvedInstrument);

  const isDifferentInstrument =
    !tab.instrument ||
    tab.instrument.symbol !== resolvedInstrument.symbol ||
    tab.instrument.exchange !== resolvedInstrument.exchange;

  let paneScaleOverrides = tab.paneScaleOverrides;
  if (isDifferentInstrument && paneScaleOverrides?.price) {
    const { price: _discardPrice, ...indicatorPaneOverrides } = paneScaleOverrides;
    paneScaleOverrides = indicatorPaneOverrides;
  }

  const sourceViewport = previousViewport ?? tab.viewport;
  const viewport =
    preserveViewport && isViewportMeaningful(sourceViewport)
      ? normalizePersistedViewport(sourceViewport, displayBars.length, tab.futureMarginMode, tab.displayBars.length)
      : createDefaultViewport(displayBars.length, tab.futureMarginMode);
  followSymbolName(getDrawingScopeKey(requestedInstrument), getDrawingScopeKey(resolvedInstrument));
  const drawingScopeState = bindLoadedInstrumentDrawingScope(
    {
      instrument: tab.instrument,
      drawings: tab.drawings,
      drawingScopes: tab.drawingScopes,
      displayBars: tab.displayBars,
      timeframe: tab.timeframe,
    },
    requestedInstrument,
    resolvedInstrument,
    displayBars,
    drawingsForChart,
  );

  return withDrawingsOnPrices({
    ...tab,
    instrument: resolvedInstrument,
    instrumentMeta: result.instrument ?? tab.instrumentMeta,
    requestedInstrument,
    title: `${resolvedInstrument.exchange}:${resolvedInstrument.symbol}`,
    rawBars,
    displayBars,
    events: result.events.map(toChartEvent),
    compareOverlays,
    drawings: drawingScopeState.drawings,
    drawingScopes: drawingScopeState.drawingScopes,
    selectedDrawingId: null,
    paneScaleOverrides,
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
    loadedAdjusted: result.adjusted,
      brokerDays: result.builtDaily?.brokerDays ?? null,
    loadedDividendAdjusted: result.includeDividendAdjustments,
    loadedRightsAdjusted: result.includeRightsAdjustments,
    priceFactors: priceFactorsOfResult(result),
  });
}

/** IPC-01 chart activation: newest bars shown while complete history loads. */
export const CHART_HISTORY_PREVIEW_PAGE_SIZE = 512;

/**
 * IPC-01: true when a tab that is starting a fresh instrument load can safely show a
 * bounded newest page first. Only daily time-based charts with no drawings or
 * compare overlays qualify, so nothing that depends on earlier history is rebound
 * or recalculated against the short page. A requested span that the page cannot
 * hold keeps the existing complete-history load.
 */
export function canShowHistoryPreview(
  tab: ChartTabState,
  sourceViewport: Viewport | undefined,
  pageSize: number,
): boolean {
  if (tab.timeframe !== 'D' || tab.chartType === 'heikinAshi' || tab.chartType === 'renko') {
    return false;
  }
  if (tab.rawBars.length > 0 || tab.drawings.length > 0 || tab.compareOverlays.length > 0) {
    return false;
  }
  const span = sourceViewport && isViewportMeaningful(sourceViewport)
    ? sourceViewport.endIndex - sourceViewport.startIndex
    : 0;
  return span < pageSize;
}

/**
 * IPC-01: show a bounded newest page. Drawings, drawing scopes, compare overlays,
 * price ranges and loaded-mode claims stay untouched, and the page never enters the
 * shared instrument cache. The complete result replaces it through applyEodResultToTab.
 */
export function applyHistoryPreviewToTab(
  tab: ChartTabState,
  page: EodDataResult,
  preserveViewport: boolean,
  previousViewport?: Viewport,
): ChartTabState {
  const rawBars = page.bars.map(toBar);
  const displayBars = buildChartDisplayBars(
    rawBars,
    tab.timeframe,
    tab.chartType,
    tab.renkoBrickSize,
    tab.renkoSettings,
    weekStartsOnForExchange(tab.instrument?.exchange),
  );
  const sourceViewport = previousViewport ?? tab.viewport;
  const viewport =
    preserveViewport && isViewportMeaningful(sourceViewport)
      ? normalizePersistedViewport(sourceViewport, displayBars.length, tab.futureMarginMode, tab.displayBars.length)
      : createDefaultViewport(displayBars.length, tab.futureMarginMode);
  return {
    ...tab,
    rawBars,
    displayBars,
    events: page.events.map(toChartEvent),
    viewport,
    visibleBarCount: Math.max(0, Math.round(viewport.endIndex - viewport.startIndex)),
    hoverBar: null,
  };
}

/** IPC-01: drop a shown preview so a failed complete load never leaves a short chart. */
export function clearHistoryPreviewFromTab(tab: ChartTabState): ChartTabState {
  return {
    ...tab,
    rawBars: [],
    displayBars: [],
    events: [],
    viewport: { startIndex: 0, endIndex: 0 },
    visibleBarCount: 0,
    hoverBar: null,
  };
}

export function buildInstrumentLoadStartTab(
  tab: ChartTabState,
  instrument: InstrumentKey,
  meta?: InstrumentSummary | null,
): ChartTabState {
  const isSameInstrument =
    tab.instrument &&
    tab.instrument.symbol === instrument.symbol &&
    tab.instrument.exchange === instrument.exchange;
  const drawingScopeState = isSameInstrument
    ? { drawings: tab.drawings, drawingScopes: tab.drawingScopes }
    : activateInstrumentDrawingScope(
        {
          instrument: tab.instrument,
          drawings: tab.drawings,
          drawingScopes: tab.drawingScopes,
          displayBars: tab.displayBars,
          timeframe: tab.timeframe,
        },
        instrument,
        drawingsForChart,
      );
  // A new instrument replaces tab.instrument before the asynchronous data result arrives.
  // Clear its old manually adjusted price range now; indicator-pane ranges remain intact.
  let paneScaleOverrides = tab.paneScaleOverrides;
  if (!isSameInstrument && paneScaleOverrides.price) {
    const { price: _oldInstrumentPriceRange, ...remainingOverrides } = paneScaleOverrides;
    paneScaleOverrides = remainingOverrides;
  }

  return {
    ...tab,
    instrument,
    requestedInstrument: instrument,
    paneScaleOverrides,
    instrumentMeta: meta ?? tab.instrumentMeta,
    title: `${instrument.exchange}:${instrument.symbol}`,
    drawings: drawingScopeState.drawings,
    drawingScopes: drawingScopeState.drawingScopes,
    selectedDrawingId: isSameInstrument ? tab.selectedDrawingId : null,
    rawBars: isSameInstrument ? tab.rawBars : [],
    displayBars: isSameInstrument ? tab.displayBars : [],
    events: isSameInstrument ? tab.events : [],
    viewport: isSameInstrument ? tab.viewport : { startIndex: 0, endIndex: 0 },
    visibleBarCount: isSameInstrument ? tab.visibleBarCount : 0,
    hoverBar: null,
    loadedAdjusted: isSameInstrument ? tab.loadedAdjusted : null,
    priceFactors: isSameInstrument ? tab.priceFactors : null,
    brokerDays: isSameInstrument ? tab.brokerDays : null,
    loadedDividendAdjusted: isSameInstrument ? tab.loadedDividendAdjusted : null,
    loadedRightsAdjusted: isSameInstrument ? tab.loadedRightsAdjusted : null,
  };
}

export function buildInstrumentLoadFailureTab(
  tab: ChartTabState,
  instrument: InstrumentKey,
  meta: InstrumentSummary | null | undefined,
  adjustedMode: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
): ChartTabState {
  const isSameInstrument =
    tab.instrument &&
    tab.instrument.symbol === instrument.symbol &&
    tab.instrument.exchange === instrument.exchange;

  return {
    ...tab,
    instrument,
    requestedInstrument: instrument,
    instrumentMeta: meta ?? tab.instrumentMeta,
    title: `${instrument.exchange}:${instrument.symbol}`,
    rawBars: isSameInstrument ? tab.rawBars : [],
    displayBars: isSameInstrument ? tab.displayBars : [],
    events: isSameInstrument ? tab.events : [],
    viewport: isSameInstrument ? tab.viewport : { startIndex: 0, endIndex: 0 },
    visibleBarCount: isSameInstrument ? tab.visibleBarCount : 0,
    hoverBar: null,
    loadedAdjusted: isSameInstrument ? tab.loadedAdjusted : null,
    priceFactors: isSameInstrument ? tab.priceFactors : null,
    brokerDays: isSameInstrument ? tab.brokerDays : null,
    loadedDividendAdjusted: isSameInstrument ? tab.loadedDividendAdjusted : null,
    loadedRightsAdjusted: isSameInstrument ? tab.loadedRightsAdjusted : null,
  };
}

export function buildHydrationFailureTab(
  tab: ChartTabState,
  targetInstrument: InstrumentKey,
  adjustedMode: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
): ChartTabState {
  const isSameInstrument =
    tab.instrument &&
    tab.instrument.symbol === targetInstrument.symbol &&
    tab.instrument.exchange === targetInstrument.exchange;

  return {
    ...tab,
    requestedInstrument: targetInstrument,
    rawBars: isSameInstrument ? tab.rawBars : [],
    displayBars: isSameInstrument ? tab.displayBars : [],
    events: isSameInstrument ? tab.events : [],
    viewport: isSameInstrument ? tab.viewport : { startIndex: 0, endIndex: 0 },
    visibleBarCount: isSameInstrument ? tab.visibleBarCount : 0,
    hoverBar: null,
    loadedAdjusted: isSameInstrument ? tab.loadedAdjusted : null,
    priceFactors: isSameInstrument ? tab.priceFactors : null,
    brokerDays: isSameInstrument ? tab.brokerDays : null,
    loadedDividendAdjusted: isSameInstrument ? tab.loadedDividendAdjusted : null,
    loadedRightsAdjusted: isSameInstrument ? tab.loadedRightsAdjusted : null,
  };
}

export async function loadInstrumentResult({
  api,
  databasePath,
  instrument,
  adjusted,
  includeDividendAdjustments,
  includeRightsAdjustments,
  instrumentDataCache,
  forceReload,
  resolveIdentity,
}: LoadInstrumentResultInput): Promise<EodDataResult> {
  const generation = instrumentDataCache.getGeneration?.();
  const read = beginChartDataRead(instrumentDataCache,
    chartReadKey(databasePath, instrument, adjusted, includeDividendAdjustments, includeRightsAdjustments, resolveIdentity), forceReload);
  if (!forceReload) {
    const cachedResult = instrumentDataCache.read(
      databasePath,
      instrument,
      adjusted,
      includeDividendAdjustments,
      includeRightsAdjustments,
      resolveIdentity,
    );
    if (cachedResult) {
      return cachedResult;
    }
  }

  const result = await api.getEodData({
    symbol: instrument.symbol,
    exchange: instrument.exchange,
    adjusted,
    includeDividendAdjustments,
    includeRightsAdjustments,
    resolveIdentity,
    databasePath,
    forceReload,
  });
  if (!read.isCurrent() || generation !== instrumentDataCache.getGeneration?.()) {
    throw new ChartDataRequestSupersededError('Chart data request was invalidated before completion.');
  }
  instrumentDataCache.write(databasePath, instrument, result, resolveIdentity);
  return result;
}

export async function hydrateChartTabPayload({
  api,
  databasePath,
  tab,
  targetInstrument,
  adjusted,
  includeDividendAdjustments,
  includeRightsAdjustments,
  instrumentDataCache,
  forceReload,
}: HydrateChartTabPayloadInput): Promise<HydratedChartTabPayload> {
  const result = await loadInstrumentResult({
    api,
    databasePath,
    instrument: targetInstrument,
    adjusted,
    includeDividendAdjustments,
    includeRightsAdjustments,
    instrumentDataCache,
    forceReload,
  });
  const compareOverlays = tab.compareOverlays.length
      ? await hydrateCompareOverlays(
        tab.compareOverlays,
        tab.timeframe,
        tab.chartType,
        tab.renkoBrickSize,
        tab.renkoSettings,
        adjusted,
        includeDividendAdjustments,
        includeRightsAdjustments,
        {
          api,
          databasePath,
          readCachedInstrumentData: instrumentDataCache.read,
          writeCachedInstrumentData: instrumentDataCache.write,
          forceReload,
          cacheGeneration: instrumentDataCache.getGeneration,
          requestOwner: instrumentDataCache,
        },
      )
    : tab.compareOverlays;

  const scaled = await withScaleForDrawings(result, targetInstrument, tab.drawings.length > 0, { api, databasePath, instrumentDataCache });
  return { result: scaled, compareOverlays };
}

/**
 * H-20: the read with the scale of its prices, when a chart that waits for it has drawings: they are
 * put on their prices with the bars, not a moment later.
 */
export async function withScaleForDrawings(
  result: EodDataResult,
  instrument: InstrumentKey,
  hasDrawings: boolean,
  { api, databasePath, instrumentDataCache, resolveIdentity }: {
    api: DesktopApi;
    databasePath: string | null;
    instrumentDataCache: InstrumentDataCache;
    resolveIdentity?: boolean;
  },
): Promise<ScaledEodResult> {
  if (!hasDrawings || priceFactorsOfResult(result)) return result;
  const generation = instrumentDataCache.getGeneration?.();
  const priceFactors = await readPriceFactors(api, instrument, databasePath, result.bars, resolveIdentity);
  if (!priceFactors) return result;
  const scaled: ScaledEodResult = { ...result, priceFactors };
  if (generation === instrumentDataCache.getGeneration?.()) instrumentDataCache.write(databasePath, instrument, scaled, resolveIdentity);
  return scaled;
}

function toChartEvent(event: EodDataResult['events'][number]): ChartMarkerEvent {
  return {
    id: event.id,
    effectiveDate: event.effectiveDate,
    type: event.type,
    label: event.label,
    description: event.description,
  };
}
