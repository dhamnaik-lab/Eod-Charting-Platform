import { toBar } from '@/features/charts/chartDataUtils';
import { isIntradayChartTimeframe, isTimeBasedIntradayTimeframe } from '@/engine/chartTimeframeKind';
import { weekStartsOnForExchange } from '@/features/intraday/intradayViewSettings';
import type {
  ChartCompareOverlay,
  ChartCompareOverlayIntradayState,
  ChartType,
  OHLCBar,
  PersistedCompareOverlay,
  RenkoSettings,
} from '@/engine/types';
import type { EodDataResult, InstrumentKey } from '@/platform';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import { buildChartDisplayBars } from '@/features/charts/chartTypeTransformService';
import { beginChartDataRead, chartReadKey } from '@/features/charts/chartLoadGuard';
import { ChartDataRequestSupersededError } from '@/platform/chartRequestErrors';

export const MAX_COMPARE_OVERLAYS = 3;

const COMPARE_OVERLAY_COLORS = ['#6a9bcc', '#f6ad55', '#34d399', '#f472b6', '#facc15', '#c5663d'] as const;

export interface CompareOverlayDataContext {
  api: {
    getEodData(input: {
      symbol: string;
      exchange: string;
      adjusted?: boolean;
      includeDividendAdjustments?: boolean;
      includeRightsAdjustments?: boolean;
      databasePath?: string | null;
      forceReload?: boolean;
    }): Promise<EodDataResult>;
  } | null;
  databasePath: string | null;
  forceReload?: boolean;
  cacheGeneration?: () => number;
  requestOwner?: object;
  readCachedInstrumentData: (
    databasePath: string | null,
    instrument: InstrumentKey,
    adjusted: boolean,
    includeDividendAdjustments: boolean,
    includeRightsAdjustments: boolean,
  ) => EodDataResult | null;
  writeCachedInstrumentData: (
    databasePath: string | null,
    instrument: InstrumentKey,
    result: EodDataResult,
  ) => void;
}

export function isSameInstrumentKey(
  left: InstrumentKey | null | undefined,
  right: InstrumentKey | null | undefined,
): boolean {
  if (!left || !right) {
    return false;
  }

  return left.symbol === right.symbol && left.exchange === right.exchange;
}

export function filterCompareOverlaysForBaseInstrument(
  compareOverlays: ChartCompareOverlay[],
  baseInstrument: InstrumentKey | null,
): ChartCompareOverlay[] {
  if (!baseInstrument) {
    return compareOverlays;
  }

  return compareOverlays.filter((overlay) => !isSameInstrumentKey(overlay.instrument, baseInstrument));
}

export function pickCompareOverlayColor(
  compareOverlays: Array<Pick<PersistedCompareOverlay, 'color'>>,
): string {
  const usedColors = new Set(compareOverlays.map((overlay) => overlay.color.toLowerCase()));
  return (
    COMPARE_OVERLAY_COLORS.find((color) => !usedColors.has(color.toLowerCase())) ??
    COMPARE_OVERLAY_COLORS[compareOverlays.length % COMPARE_OVERLAY_COLORS.length]
  );
}

export function createChartCompareOverlay(
  overlay: PersistedCompareOverlay,
  _timeframe: WorkspaceTimeframe,
  _chartType: ChartType,
  _renkoBrickSize: number,
  _renkoSettings?: RenkoSettings,
): ChartCompareOverlay {
  return {
    ...overlay,
    rawBars: [],
    displayBars: [],
  };
}

export interface CompareIntradayWindow {
  fromUs: number;
  toUs: number;
}

/**
 * Computes the bounded UTC microsecond window `[fromUs, toUs)` matching the
 * primary tab's loaded time-based intraday bars. Returns `null` for tick, range,
 * Renko, daily/HTF, or empty series.
 */
export function compareIntradayWindowFromBars(
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  primaryBars: readonly OHLCBar[],
): CompareIntradayWindow | null {
  if (!isTimeBasedIntradayTimeframe(timeframe) || chartType === 'renko' || primaryBars.length === 0) {
    return null;
  }
  const firstTs = primaryBars[0].timestamp;
  const lastTs = primaryBars[primaryBars.length - 1].timestamp;
  if (!Number.isFinite(firstTs) || !Number.isFinite(lastTs)) {
    return null;
  }
  const minTs = Math.min(firstTs, lastTs);
  const maxTs = Math.max(firstTs, lastTs);
  const fromUs = Math.max(0, Math.floor(minTs) * 1_000);
  const toUs = (Math.floor(maxTs) + 1) * 1_000;
  return Number.isSafeInteger(fromUs) && Number.isSafeInteger(toUs) && toUs > fromUs ? { fromUs, toUs } : null;
}

export function compareIntradayKey(
  instrument: InstrumentKey,
  timeframe: string,
  window: CompareIntradayWindow,
): string {
  return `${instrument.exchange}|${instrument.symbol}|${timeframe}|${window.fromUs}|${window.toUs}`;
}

export function applyCompareOverlayResult(
  overlay: ChartCompareOverlay,
  result: EodDataResult,
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  renkoBrickSize: number,
  renkoSettings?: RenkoSettings,
): ChartCompareOverlay {
  const rawBars = result.bars.map(toBar);
  return {
    ...overlay,
    instrumentMeta: result.instrument ?? overlay.instrumentMeta ?? null,
    rawBars,
    displayBars: buildChartDisplayBars(
      compareSourceBars(rawBars, overlay, timeframe, chartType), timeframe, chartType, renkoBrickSize, renkoSettings,
      weekStartsOnForExchange((result.instrument ?? overlay.instrument)?.exchange),
    ),
  };
}

export function applyCompareOverlayIntraday(
  overlay: ChartCompareOverlay,
  intraday: ChartCompareOverlayIntradayState | null,
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  renkoBrickSize: number,
  renkoSettings?: RenkoSettings,
): ChartCompareOverlay {
  const next: ChartCompareOverlay = {
    ...overlay,
    intraday,
  };
  return {
    ...next,
    displayBars: buildChartDisplayBars(
      compareSourceBars(next.rawBars, next, timeframe, chartType),
      timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
      weekStartsOnForExchange((next.instrumentMeta ?? next.instrument)?.exchange),
    ),
  };
}

/**
 * Selects the source bars for a compare overlay: daily history on D/W/M/Q/Y,
 * stored time-based intraday history on s/m/h (excluding Renko), and empty on
 * tick/range charts where timestamps cannot align across symbols.
 */
function compareSourceBars(
  rawBars: OHLCBar[],
  overlay: Pick<ChartCompareOverlay, 'intraday'>,
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
): OHLCBar[] {
  if (!isIntradayChartTimeframe(timeframe)) {
    return rawBars;
  }
  if (!isTimeBasedIntradayTimeframe(timeframe) || chartType === 'renko') {
    return [];
  }
  return overlay.intraday && overlay.intraday.timeframe === timeframe && overlay.intraday.status === 'ready'
    ? overlay.intraday.bars
    : [];
}

export function applyCompareOverlaysTimeframe(
  compareOverlays: ChartCompareOverlay[],
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  renkoBrickSize: number,
  renkoSettings?: RenkoSettings,
): ChartCompareOverlay[] {
  return compareOverlays.map((overlay) => ({
    ...overlay,
    displayBars: buildChartDisplayBars(
      compareSourceBars(overlay.rawBars, overlay, timeframe, chartType),
      timeframe,
      chartType,
      renkoBrickSize,
      renkoSettings,
      weekStartsOnForExchange(overlay.instrument?.exchange),
    ),
  }));
}

export async function loadCompareOverlayResult(
  overlay: Pick<ChartCompareOverlay, 'instrument'>,
  adjusted: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
  context: CompareOverlayDataContext,
): Promise<EodDataResult> {
  if (!context.api) {
    throw new Error('Desktop API unavailable.');
  }

  const generation = context.cacheGeneration?.();
  const read = context.requestOwner ? beginChartDataRead(context.requestOwner,
    chartReadKey(context.databasePath, overlay.instrument, adjusted, includeDividendAdjustments, includeRightsAdjustments), context.forceReload) : null;
  const cachedResult = context.forceReload ? null : context.readCachedInstrumentData(
    context.databasePath,
    overlay.instrument,
    adjusted,
    includeDividendAdjustments,
    includeRightsAdjustments,
  );
  if (cachedResult) {
    return cachedResult;
  }

  const result = await context.api.getEodData({
    symbol: overlay.instrument.symbol,
    exchange: overlay.instrument.exchange,
    adjusted,
    includeDividendAdjustments,
    includeRightsAdjustments,
    databasePath: context.databasePath,
    forceReload: context.forceReload,
  });
  if ((read && !read.isCurrent()) || generation !== context.cacheGeneration?.()) {
    throw new ChartDataRequestSupersededError('Compare data request was invalidated before completion.');
  }
  context.writeCachedInstrumentData(context.databasePath, overlay.instrument, result);
  return result;
}

export async function hydrateCompareOverlays(
  compareOverlays: ChartCompareOverlay[],
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  renkoBrickSize: number,
  renkoSettings: RenkoSettings | undefined,
  adjusted: boolean,
  includeDividendAdjustments: boolean,
  includeRightsAdjustments: boolean,
  context: CompareOverlayDataContext,
): Promise<ChartCompareOverlay[]> {
  return Promise.all(
    compareOverlays.map(async (overlay) => {
      try {
        const result = await loadCompareOverlayResult(
          overlay,
          adjusted,
          includeDividendAdjustments,
          includeRightsAdjustments,
          context,
        );
        return applyCompareOverlayResult(
          overlay,
          result,
          timeframe,
          chartType,
          renkoBrickSize,
          renkoSettings,
        );
      } catch (error) {
        // Let the owning chart retry cancellations; real failures must not
        // silently replace comparison history with an empty successful result.
        if (error instanceof ChartDataRequestSupersededError) throw error;
        throw new Error(`Comparison history for ${overlay.instrument.exchange}:${overlay.instrument.symbol} failed. ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
}
