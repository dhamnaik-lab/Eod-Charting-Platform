import type { EodBar, ScannerResult } from '@/features/scanner/types';
import { evaluatePatternLifecycle, isDevelopingLifecycleStage } from './lifecycle';
import type { ChartPatternLifecycle } from './types';

export const DEFAULT_OUTCOME_FORWARD_HORIZONS = [5, 10, 20, 60] as const;

export type VolumeConfirmationBucket = 'confirmed' | 'unconfirmed' | 'unavailable';
export type MarketRegimeBucket = 'uptrend' | 'sideways' | 'downtrend' | 'unknown';

export interface ForwardReturnAggregate {
  horizonBars: number;
  meanPct: number | null;
  count: number;
}

export interface PatternTypeOutcomeStats {
  scannerId: string;
  scannerName: string;
  totalEpisodes: number;
  targetReachedCount: number;
  failedCount: number;
  resolvedCount: number;
  expiredCount: number;
  activeCount: number;
  developingCount: number;
  unknownCount: number;
  unresolvedCount: number;
  winRatePct: number | null;
  avgBarsToOutcome: number | null;
  barsToOutcomeCount: number;
  forwardReturns: Record<number, ForwardReturnAggregate>;
  avgMfePct: number | null;
  avgMaePct: number | null;
  excursionCount: number;
}

export interface PatternVolumeConfirmationStats extends Omit<PatternTypeOutcomeStats, 'scannerId' | 'scannerName'> {
  bucket: VolumeConfirmationBucket;
  label: string;
}

export interface PatternMarketRegimeStats extends Omit<PatternTypeOutcomeStats, 'scannerId' | 'scannerName'> {
  regime: MarketRegimeBucket;
  label: string;
}

export interface PatternOutcomeStatsSummary {
  rows: PatternTypeOutcomeStats[];
  totals: Omit<PatternTypeOutcomeStats, 'scannerId' | 'scannerName'>;
  volumeBreakdowns: PatternVolumeConfirmationStats[];
  regimeBreakdowns: PatternMarketRegimeStats[];
  horizons: number[];
  asOfDate: string | null;
}

export type BarsLookup =
  | ReadonlyMap<string, readonly EodBar[]>
  | ((instrumentKey: string) => readonly EodBar[] | undefined);

export function getInstrumentBarsKey(exchange: string, symbol: string): string {
  return `${exchange}:${symbol}`;
}

interface MutableBucket {
  scannerId: string;
  scannerName: string;
  totalEpisodes: number;
  targetReachedCount: number;
  failedCount: number;
  expiredCount: number;
  activeCount: number;
  developingCount: number;
  unknownCount: number;
  barsToOutcomeSum: number;
  barsToOutcomeCount: number;
  forwardSums: Map<number, number>;
  forwardCounts: Map<number, number>;
  mfeSum: number;
  maeSum: number;
  excursionCount: number;
}

function createMutableBucket(
  scannerId: string,
  scannerName: string,
  horizons: readonly number[],
): MutableBucket {
  const forwardSums = new Map<number, number>();
  const forwardCounts = new Map<number, number>();
  for (const h of horizons) {
    forwardSums.set(h, 0);
    forwardCounts.set(h, 0);
  }
  return {
    scannerId,
    scannerName,
    totalEpisodes: 0,
    targetReachedCount: 0,
    failedCount: 0,
    expiredCount: 0,
    activeCount: 0,
    developingCount: 0,
    unknownCount: 0,
    barsToOutcomeSum: 0,
    barsToOutcomeCount: 0,
    forwardSums,
    forwardCounts,
    mfeSum: 0,
    maeSum: 0,
    excursionCount: 0,
  };
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function findLastIndexOnOrBefore(
  bars: readonly EodBar[],
  date: string,
  maxIndex = bars.length - 1,
): number {
  const limit = Math.min(maxIndex, bars.length - 1);
  for (let i = limit; i >= 0; i -= 1) {
    if (bars[i]!.date <= date) {
      return i;
    }
  }
  return -1;
}

function lookupBars(
  barsLookup: BarsLookup | undefined,
  exchange: string,
  symbol: string,
): readonly EodBar[] | undefined {
  if (!barsLookup) return undefined;
  const key = getInstrumentBarsKey(exchange, symbol);
  if (typeof barsLookup === 'function') {
    return barsLookup(key);
  }
  return barsLookup.get(key);
}

function classifyLifecycleStage(bucket: MutableBucket, lifecycle: ChartPatternLifecycle | undefined): void {
  const stage = lifecycle?.stage;
  if (stage === 'target-reached') {
    bucket.targetReachedCount += 1;
  } else if (stage === 'failed') {
    bucket.failedCount += 1;
  } else if (stage === 'expired') {
    bucket.expiredCount += 1;
  } else if (stage === 'breakout' || stage === 'confirmed' || stage === 'retest') {
    bucket.activeCount += 1;
  } else if (stage === 'developing' || stage === 'near-breakout') {
    bucket.developingCount += 1;
  } else {
    bucket.unknownCount += 1;
  }

  if (
    typeof lifecycle?.barsToOutcome === 'number' &&
    Number.isFinite(lifecycle.barsToOutcome) &&
    lifecycle.barsToOutcome >= 0
  ) {
    bucket.barsToOutcomeSum += lifecycle.barsToOutcome;
    bucket.barsToOutcomeCount += 1;
  }
}

function accumulateBucket(target: MutableBucket, source: MutableBucket, horizons: readonly number[]): void {
  target.totalEpisodes += source.totalEpisodes;
  target.targetReachedCount += source.targetReachedCount;
  target.failedCount += source.failedCount;
  target.expiredCount += source.expiredCount;
  target.activeCount += source.activeCount;
  target.developingCount += source.developingCount;
  target.unknownCount += source.unknownCount;
  target.barsToOutcomeSum += source.barsToOutcomeSum;
  target.barsToOutcomeCount += source.barsToOutcomeCount;
  for (const h of horizons) {
    target.forwardSums.set(h, (target.forwardSums.get(h) ?? 0) + (source.forwardSums.get(h) ?? 0));
    target.forwardCounts.set(h, (target.forwardCounts.get(h) ?? 0) + (source.forwardCounts.get(h) ?? 0));
  }
  target.mfeSum += source.mfeSum;
  target.maeSum += source.maeSum;
  target.excursionCount += source.excursionCount;
}

function finalizeBucket(bucket: MutableBucket, horizons: readonly number[]): PatternTypeOutcomeStats {
  const resolvedCount = bucket.targetReachedCount + bucket.failedCount;
  const unresolvedCount = bucket.activeCount + bucket.developingCount + bucket.unknownCount;
  const forwardReturns: Record<number, ForwardReturnAggregate> = {};
  for (const h of horizons) {
    const count = bucket.forwardCounts.get(h) ?? 0;
    const sum = bucket.forwardSums.get(h) ?? 0;
    forwardReturns[h] = {
      horizonBars: h,
      meanPct: count > 0 ? round(sum / count, 2) : null,
      count,
    };
  }

  return {
    scannerId: bucket.scannerId,
    scannerName: bucket.scannerName,
    totalEpisodes: bucket.totalEpisodes,
    targetReachedCount: bucket.targetReachedCount,
    failedCount: bucket.failedCount,
    resolvedCount,
    expiredCount: bucket.expiredCount,
    activeCount: bucket.activeCount,
    developingCount: bucket.developingCount,
    unknownCount: bucket.unknownCount,
    unresolvedCount,
    winRatePct: resolvedCount > 0 ? round((bucket.targetReachedCount / resolvedCount) * 100, 1) : null,
    avgBarsToOutcome:
      bucket.barsToOutcomeCount > 0
        ? round(bucket.barsToOutcomeSum / bucket.barsToOutcomeCount, 1)
        : null,
    barsToOutcomeCount: bucket.barsToOutcomeCount,
    forwardReturns,
    avgMfePct: bucket.excursionCount > 0 ? round(bucket.mfeSum / bucket.excursionCount, 2) : null,
    avgMaePct: bucket.excursionCount > 0 ? round(bucket.maeSum / bucket.excursionCount, 2) : null,
    excursionCount: bucket.excursionCount,
  };
}

const VOLUME_BUCKET_META: Record<VolumeConfirmationBucket, { order: number; label: string }> = {
  confirmed: { order: 0, label: 'Volume Confirmed (>= 1.5x)' },
  unconfirmed: { order: 1, label: 'Low / Normal Volume (< 1.5x)' },
  unavailable: { order: 2, label: 'No Volume Data' },
};

const REGIME_BUCKET_META: Record<MarketRegimeBucket, { order: number; label: string }> = {
  uptrend: { order: 0, label: 'Bullish Regime (> 50-SMA)' },
  sideways: { order: 1, label: 'Sideways / Range-Bound' },
  downtrend: { order: 2, label: 'Bearish Regime (< 50-SMA)' },
  unknown: { order: 3, label: 'Unknown Regime (< 50 bars)' },
};

export function classifyCausalVolumeConfirmation(
  result: ScannerResult,
  causalBars: readonly EodBar[] | undefined,
  breakoutIndex: number,
): VolumeConfirmationBucket {
  const values = result.values;
  if (values) {
    for (const candidate of [values.volume_ratio, values.vol_ratio, values.volumeRatio]) {
      if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
        return candidate >= 1.5 ? 'confirmed' : 'unconfirmed';
      }
    }
  }

  if (!causalBars || breakoutIndex < 20 || breakoutIndex >= causalBars.length) {
    return 'unavailable';
  }
  const breakoutVol = causalBars[breakoutIndex]!.volume;
  if (typeof breakoutVol !== 'number' || !Number.isFinite(breakoutVol) || breakoutVol <= 0) {
    return 'unavailable';
  }

  let volSum = 0;
  let validCount = 0;
  for (let i = breakoutIndex - 20; i < breakoutIndex; i += 1) {
    const vol = causalBars[i]!.volume;
    if (typeof vol === 'number' && Number.isFinite(vol) && vol > 0) {
      volSum += vol;
      validCount += 1;
    }
  }
  if (validCount < 10 || volSum <= 0) {
    return 'unavailable';
  }
  const avgVol = volSum / validCount;
  return breakoutVol / avgVol >= 1.5 ? 'confirmed' : 'unconfirmed';
}

export function classifyCausalMarketRegime(
  causalBars: readonly EodBar[] | undefined,
  breakoutIndex: number,
): MarketRegimeBucket {
  if (!causalBars || breakoutIndex < 49 || breakoutIndex >= causalBars.length) {
    return 'unknown';
  }
  const closeNow = causalBars[breakoutIndex]!.close;
  const close20Ago = causalBars[breakoutIndex - 20]!.close;
  if (
    typeof closeNow !== 'number' ||
    !Number.isFinite(closeNow) ||
    closeNow <= 0 ||
    typeof close20Ago !== 'number' ||
    !Number.isFinite(close20Ago)
  ) {
    return 'unknown';
  }

  let smaSum = 0;
  for (let i = breakoutIndex - 49; i <= breakoutIndex; i += 1) {
    const close = causalBars[i]!.close;
    if (typeof close !== 'number' || !Number.isFinite(close)) {
      return 'unknown';
    }
    smaSum += close;
  }
  const sma50 = smaSum / 50;
  if (closeNow > sma50 * 1.01 && closeNow >= close20Ago) {
    return 'uptrend';
  }
  if (closeNow < sma50 * 0.99 && closeNow <= close20Ago) {
    return 'downtrend';
  }
  return 'sideways';
}

/**
 * Computes strictly causal per-pattern historical outcome statistics without future bar leakage
 * or imputation of incomplete forward windows or unresolved episodes.
 */
export function computePatternOutcomeStats(
  results: readonly ScannerResult[],
  barsLookup?: BarsLookup,
  options?: { asOfDate?: string | null; horizons?: readonly number[] },
): PatternOutcomeStatsSummary {
  const horizons = Array.from(
    new Set(
      (options?.horizons ?? DEFAULT_OUTCOME_FORWARD_HORIZONS).filter(
        (h) => Number.isInteger(h) && h > 0,
      ),
    ),
  ).sort((a, b) => a - b);
  const cutoffDate = options?.asOfDate ? options.asOfDate.trim() || null : null;

  const buckets = new Map<string, MutableBucket>();
  const volumeBuckets = new Map<VolumeConfirmationBucket, MutableBucket>();
  const regimeBuckets = new Map<MarketRegimeBucket, MutableBucket>();
  const causalCache = new Map<string, { causalBars: readonly EodBar[]; asOfIndex: number }>();

  const getOrCreateVolumeBucket = (key: VolumeConfirmationBucket) => {
    let entry = volumeBuckets.get(key);
    if (!entry) {
      entry = createMutableBucket(key, VOLUME_BUCKET_META[key].label, horizons);
      volumeBuckets.set(key, entry);
    }
    return entry;
  };

  const getOrCreateRegimeBucket = (key: MarketRegimeBucket) => {
    let entry = regimeBuckets.get(key);
    if (!entry) {
      entry = createMutableBucket(key, REGIME_BUCKET_META[key].label, horizons);
      regimeBuckets.set(key, entry);
    }
    return entry;
  };

  const getCausalSlice = (exchange: string, symbol: string) => {
    const key = getInstrumentBarsKey(exchange, symbol);
    const cached = causalCache.get(key);
    if (cached) return cached;
    const raw = lookupBars(barsLookup, exchange, symbol);
    if (!raw || raw.length === 0) return null;
    const asOfIndex = cutoffDate ? findLastIndexOnOrBefore(raw, cutoffDate) : raw.length - 1;
    if (asOfIndex < 0) return null;
    const causalBars = asOfIndex === raw.length - 1 ? raw : raw.slice(0, asOfIndex + 1);
    const entry = { causalBars, asOfIndex };
    causalCache.set(key, entry);
    return entry;
  };

  for (const result of results) {
    if (!result.chartPattern) continue;
    if (cutoffDate && result.date > cutoffDate) continue;

    let bucket = buckets.get(result.scannerId);
    if (!bucket) {
      bucket = createMutableBucket(result.scannerId, result.scannerName, horizons);
      buckets.set(result.scannerId, bucket);
    }
    bucket.totalEpisodes += 1;

    const slice = getCausalSlice(result.exchange, result.symbol);
    if (!slice) {
      const existingLifecycle = result.chartPattern.lifecycle;
      const safeLifecycle =
        cutoffDate && existingLifecycle && existingLifecycle.asOfDate > cutoffDate
          ? undefined
          : existingLifecycle;
      classifyLifecycleStage(bucket, safeLifecycle);

      const volKey = classifyCausalVolumeConfirmation(result, undefined, -1);
      const volBucket = getOrCreateVolumeBucket(volKey);
      volBucket.totalEpisodes += 1;
      classifyLifecycleStage(volBucket, safeLifecycle);

      const regBucket = getOrCreateRegimeBucket('unknown');
      regBucket.totalEpisodes += 1;
      classifyLifecycleStage(regBucket, safeLifecycle);
      continue;
    }

    const { causalBars, asOfIndex } = slice;
    const effectiveAsOfDate = causalBars[asOfIndex]!.date;
    const existingLifecycle = result.chartPattern.lifecycle;
    const lifecycle =
      existingLifecycle?.asOfDate === effectiveAsOfDate
        ? existingLifecycle
        : evaluatePatternLifecycle(result, causalBars, { asOfDate: effectiveAsOfDate }).chartPattern
            ?.lifecycle;

    const breakoutIndex = findLastIndexOnOrBefore(causalBars, result.date, asOfIndex);
    const volKey = classifyCausalVolumeConfirmation(result, causalBars, breakoutIndex);
    const regKey = classifyCausalMarketRegime(causalBars, breakoutIndex);
    const volBucket = getOrCreateVolumeBucket(volKey);
    const regBucket = getOrCreateRegimeBucket(regKey);
    volBucket.totalEpisodes += 1;
    regBucket.totalEpisodes += 1;

    classifyLifecycleStage(bucket, lifecycle);
    classifyLifecycleStage(volBucket, lifecycle);
    classifyLifecycleStage(regBucket, lifecycle);

    const isDirectional = result.direction === 'bullish' || result.direction === 'bearish';
    if (!isDirectional || isDevelopingLifecycleStage(lifecycle?.stage)) {
      continue;
    }

    if (breakoutIndex < 0) continue;

    const entryClose = causalBars[breakoutIndex]!.close;
    if (typeof entryClose !== 'number' || !Number.isFinite(entryClose) || entryClose <= 0) {
      continue;
    }
    const isBearish = result.direction === 'bearish';

    for (const h of horizons) {
      const targetIndex = breakoutIndex + h;
      if (targetIndex > asOfIndex) continue;
      const fwdClose = causalBars[targetIndex]!.close;
      if (typeof fwdClose !== 'number' || !Number.isFinite(fwdClose)) continue;
      const retPct = isBearish
        ? ((entryClose - fwdClose) / entryClose) * 100
        : ((fwdClose - entryClose) / entryClose) * 100;
      bucket.forwardSums.set(h, (bucket.forwardSums.get(h) ?? 0) + retPct);
      bucket.forwardCounts.set(h, (bucket.forwardCounts.get(h) ?? 0) + 1);
      volBucket.forwardSums.set(h, (volBucket.forwardSums.get(h) ?? 0) + retPct);
      volBucket.forwardCounts.set(h, (volBucket.forwardCounts.get(h) ?? 0) + 1);
      regBucket.forwardSums.set(h, (regBucket.forwardSums.get(h) ?? 0) + retPct);
      regBucket.forwardCounts.set(h, (regBucket.forwardCounts.get(h) ?? 0) + 1);
    }

    const outcomeIndex = lifecycle?.outcomeDate
      ? findLastIndexOnOrBefore(causalBars, lifecycle.outcomeDate, asOfIndex)
      : -1;
    const evalEndIndex = outcomeIndex >= 0 ? Math.min(asOfIndex, outcomeIndex) : asOfIndex;
    if (evalEndIndex > breakoutIndex) {
      let maxFav = 0;
      let minAdv = 0;
      for (let i = breakoutIndex + 1; i <= evalEndIndex; i += 1) {
        const bar = causalBars[i]!;
        const favPct = isBearish
          ? ((entryClose - bar.low) / entryClose) * 100
          : ((bar.high - entryClose) / entryClose) * 100;
        const advPct = isBearish
          ? ((entryClose - bar.high) / entryClose) * 100
          : ((bar.low - entryClose) / entryClose) * 100;
        if (Number.isFinite(favPct) && favPct > maxFav) maxFav = favPct;
        if (Number.isFinite(advPct) && advPct < minAdv) minAdv = advPct;
      }
      bucket.mfeSum += maxFav;
      bucket.maeSum += minAdv;
      bucket.excursionCount += 1;
      volBucket.mfeSum += maxFav;
      volBucket.maeSum += minAdv;
      volBucket.excursionCount += 1;
      regBucket.mfeSum += maxFav;
      regBucket.maeSum += minAdv;
      regBucket.excursionCount += 1;
    }
  }

  const totalBucket = createMutableBucket('__total__', 'Total', horizons);
  for (const bucket of buckets.values()) {
    accumulateBucket(totalBucket, bucket, horizons);
  }

  const rows = [...buckets.values()]
    .map((bucket) => finalizeBucket(bucket, horizons))
    .sort((a, b) => {
      if (b.totalEpisodes !== a.totalEpisodes) return b.totalEpisodes - a.totalEpisodes;
      if (b.resolvedCount !== a.resolvedCount) return b.resolvedCount - a.resolvedCount;
      return a.scannerName.localeCompare(b.scannerName);
    });

  const volumeBreakdowns: PatternVolumeConfirmationStats[] = [...volumeBuckets.entries()]
    .sort(([a], [b]) => VOLUME_BUCKET_META[a].order - VOLUME_BUCKET_META[b].order)
    .map(([key, bkt]) => {
      const { scannerId: _id, scannerName: _name, ...rest } = finalizeBucket(bkt, horizons);
      return {
        bucket: key,
        label: VOLUME_BUCKET_META[key].label,
        ...rest,
      };
    });

  const regimeBreakdowns: PatternMarketRegimeStats[] = [...regimeBuckets.entries()]
    .sort(([a], [b]) => REGIME_BUCKET_META[a].order - REGIME_BUCKET_META[b].order)
    .map(([key, bkt]) => {
      const { scannerId: _id, scannerName: _name, ...rest } = finalizeBucket(bkt, horizons);
      return {
        regime: key,
        label: REGIME_BUCKET_META[key].label,
        ...rest,
      };
    });

  const { scannerId: _id, scannerName: _name, ...totals } = finalizeBucket(totalBucket, horizons);

  return {
    rows,
    totals,
    volumeBreakdowns,
    regimeBreakdowns,
    horizons,
    asOfDate: cutoffDate,
  };
}

/**
 * Formats a percentage metric for compact table display, returning an em-dash when unavailable.
 */
export function formatOutcomePct(
  value: number | null,
  signed = false,
  decimals = 1,
): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const fixed = value.toFixed(decimals);
  if (signed && value > 0) {
    return `+${fixed}%`;
  }
  return `${fixed}%`;
}
