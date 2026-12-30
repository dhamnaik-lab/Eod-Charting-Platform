import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
  type RenderableZone,
} from '../base';
import { getCompactIndicatorDisplayLabel } from '../catalog';
import { detectSwings, extractSessionLevels } from './core';
import { computeLiquiditySeries } from './liquidity';
import { computeMarketStructureSeries } from './market-structure';
import { ICT_DEFAULT_LEFT_LEN, ICT_DEFAULT_RIGHT_LEN } from './types';

export interface PremiumDiscountSeries {
  rangeHigh: Array<number | null>;
  rangeLow: Array<number | null>;
  eq: Array<number | null>;
  pdZone: Array<-1 | 0 | 1>;
}

/**
 * Dealing-range Premium/Discount and 50% Equilibrium series from causal swings.
 *
 * Returns `pdZone = +1` above equilibrium (Premium), `-1` below (Discount), `0` at
 * equilibrium or before a valid dealing range (`lastHigh > lastLow`) is established.
 */
export function computePremiumDiscountSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
): PremiumDiscountSeries {
  const n = bars.length;
  const rangeHigh: Array<number | null> = new Array(n).fill(null);
  const rangeLow: Array<number | null> = new Array(n).fill(null);
  const eq: Array<number | null> = new Array(n).fill(null);
  const pdZone: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { rangeHigh, rangeLow, eq, pdZone };

  const pivots = detectSwings(bars, leftLen, rightLen);
  let pivotCursor = 0;
  let lastHigh: number | null = null;
  let lastLow: number | null = null;

  for (let i = 0; i < n; i += 1) {
    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmIndex === i) {
      const p = pivots[pivotCursor];
      pivotCursor += 1;
      if (p.kind === 'high') lastHigh = p.price;
      else lastLow = p.price;
    }
    if (lastHigh !== null && lastLow !== null && lastHigh > lastLow) {
      const mid = (lastHigh + lastLow) * 0.5;
      rangeHigh[i] = lastHigh;
      rangeLow[i] = lastLow;
      eq[i] = mid;
      pdZone[i] = bars[i].close > mid ? 1 : bars[i].close < mid ? -1 : 0;
    }
  }
  return { rangeHigh, rangeLow, eq, pdZone };
}

export interface IpdaSeries {
  high: Array<number | null>;
  low: Array<number | null>;
  mid: Array<number | null>;
}

/** Causal rolling IPDA lookback range (`lookback` bars including the current bar). */
export function computeIpdaSeries(bars: readonly OHLCBar[], lookback = 20): IpdaSeries {
  const n = bars.length;
  const high: Array<number | null> = new Array(n).fill(null);
  const low: Array<number | null> = new Array(n).fill(null);
  const mid: Array<number | null> = new Array(n).fill(null);
  const period = Math.max(1, Math.floor(lookback));
  if (n < period) return { high, low, mid };

  for (let i = period - 1; i < n; i += 1) {
    let hi = Number.NEGATIVE_INFINITY;
    let lo = Number.POSITIVE_INFINITY;
    for (let j = i - period + 1; j <= i; j += 1) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    high[i] = hi;
    low[i] = lo;
    mid[i] = (hi + lo) * 0.5;
  }
  return { high, low, mid };
}

/**
 * Causal session/daily bias computed strictly from prior completed sessions.
 *
 * Uses `extractSessionLevels(bars)` so intraday charts honour `dayKey` and skip
 * incomplete leading days (`olderBarsNotLoaded: true`).
 */
export function computeDailyBiasSeries(bars: readonly OHLCBar[]): Array<-1 | 0 | 1> {
  const n = bars.length;
  const out: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return out;

  const sessions = extractSessionLevels(bars);
  const completeSessions: Array<{
    open: number;
    high: number;
    low: number;
    close: number;
  }> = [];

  for (const session of sessions) {
    let bias: -1 | 0 | 1 = 0;
    const count = completeSessions.length;
    if (count >= 2) {
      const prev = completeSessions[count - 1];
      const prevPrev = completeSessions[count - 2];
      if (prev.close > prevPrev.high || (prev.close > prevPrev.close && prev.low >= prevPrev.low)) {
        bias = 1;
      } else if (
        prev.close < prevPrev.low
        || (prev.close < prevPrev.close && prev.high <= prevPrev.high)
      ) {
        bias = -1;
      } else {
        bias = prev.close > prevPrev.close ? 1 : prev.close < prevPrev.close ? -1 : 0;
      }
    } else if (count === 1) {
      const prev = completeSessions[0];
      bias = prev.close > prev.open ? 1 : prev.close < prev.open ? -1 : 0;
    }

    for (let i = session.startIndex; i <= session.endIndex; i += 1) {
      out[i] = bias;
    }
    if (session.complete) {
      completeSessions.push({
        open: bars[session.startIndex].open,
        high: session.high,
        low: session.low,
        close: session.close,
      });
    }
  }
  return out;
}

/**
 * Draw on Liquidity (DOL): nearest active unswept BSL/SSL pool aligned with bias.
 */
export function computeDolSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
): Array<number | null> {
  const n = bars.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n === 0) return out;

  const dailyBias = computeDailyBiasSeries(bars);
  const ms = computeMarketStructureSeries(bars, leftLen, rightLen);
  const liq = computeLiquiditySeries(bars, leftLen, rightLen);

  for (let i = 0; i < n; i += 1) {
    const dir = dailyBias[i] !== 0 ? dailyBias[i] : ms.msBias[i];
    const bslVal = liq.bsl[i];
    const sslVal = liq.ssl[i];
    if (dir > 0) {
      out[i] = bslVal ?? sslVal;
    } else if (dir < 0) {
      out[i] = sslVal ?? bslVal;
    } else if (bslVal !== null && sslVal !== null) {
      const close = bars[i].close;
      out[i] = Math.abs(bslVal - close) <= Math.abs(sslVal - close) ? bslVal : sslVal;
    } else {
      out[i] = bslVal ?? sslVal;
    }
  }
  return out;
}

export const buildICT_PREMIUM_DISCOUNT: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_PREMIUM_DISCOUNT' }>
> = (bars, indicator) => {
  const premiumColor = indicator.premiumColor ?? 'rgba(239, 83, 80, 0.14)';
  const discountColor = indicator.discountColor ?? 'rgba(38, 166, 154, 0.14)';
  const eqColor = indicator.eqColor ?? '#f4d35e';
  const series = computePremiumDiscountSeries(bars, indicator.leftLen, indicator.rightLen);

  // Build strictly causal zone boxes: freeze prior boxes at `endIndex = i` with
  // `state = 'mitigated'` when a new dealing range replaces them. Keep all archived
  // zones intact so `prefixStability.test.ts` never observes retroactive eviction.
  const zones: RenderableZone[] = [];
  let activePrem: RenderableZone | null = null;
  let activeDisc: RenderableZone | null = null;
  let prevHigh: number | null = null;
  let prevLow: number | null = null;

  for (let i = 0; i < bars.length; i += 1) {
    const hi = series.rangeHigh[i];
    const lo = series.rangeLow[i];
    const mid = series.eq[i];
    if (hi === null || lo === null || mid === null) continue;

    if (hi !== prevHigh || lo !== prevLow) {
      if (activePrem) {
        activePrem.state = 'mitigated';
        activePrem.endIndex = i;
        zones.push(activePrem);
      }
      if (activeDisc) {
        activeDisc.state = 'mitigated';
        activeDisc.endIndex = i;
        zones.push(activeDisc);
      }
      activePrem = {
        id: `pd-prem-${i}`,
        startIndex: i,
        endIndex: i,
        top: hi,
        bottom: mid,
        fillColor: premiumColor,
        borderColor: 'rgba(239, 83, 80, 0.45)',
        label: 'PREM',
        state: 'active',
      };
      activeDisc = {
        id: `pd-disc-${i}`,
        startIndex: i,
        endIndex: i,
        top: mid,
        bottom: lo,
        fillColor: discountColor,
        borderColor: 'rgba(38, 166, 154, 0.45)',
        label: 'DISC',
        state: 'active',
      };
      prevHigh = hi;
      prevLow = lo;
    } else if (activePrem && activeDisc) {
      activePrem.endIndex = i;
      activeDisc.endIndex = i;
    }
  }
  if (activePrem) zones.push(activePrem);
  if (activeDisc) zones.push(activeDisc);

  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('rangeHigh', 'Range High', series.rangeHigh, bars.length, '#ef5350', 1, 'dashed'),
      buildLineSeries('eq', 'Equilibrium (50%)', series.eq, bars.length, eqColor, 1.3, 'dashed'),
      buildLineSeries('rangeLow', 'Range Low', series.rangeLow, bars.length, '#26a69a', 1, 'dashed'),
    ],
    zones,
  };
};

export const buildICT_IPDA: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_IPDA' }>> = (
  bars,
  indicator,
) => {
  const baseColor = indicator.color ?? '#5dafff';
  const s20 = computeIpdaSeries(bars, indicator.shortLen);
  const s40 = computeIpdaSeries(bars, indicator.midLen);
  const s60 = computeIpdaSeries(bars, indicator.longLen);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('ipdaShortHigh', `IPDA ${indicator.shortLen}H`, s20.high, bars.length, baseColor, 1.1, 'dotted'),
      buildLineSeries('ipdaShortLow', `IPDA ${indicator.shortLen}L`, s20.low, bars.length, baseColor, 1.1, 'dotted'),
      buildLineSeries('ipdaMidHigh', `IPDA ${indicator.midLen}H`, s40.high, bars.length, '#ff9f43', 1.1, 'dashed'),
      buildLineSeries('ipdaMidLow', `IPDA ${indicator.midLen}L`, s40.low, bars.length, '#ff9f43', 1.1, 'dashed'),
      buildLineSeries('ipdaLongHigh', `IPDA ${indicator.longLen}H`, s60.high, bars.length, '#ab47bc', 1.3, 'solid'),
      buildLineSeries('ipdaLongLow', `IPDA ${indicator.longLen}L`, s60.low, bars.length, '#ab47bc', 1.3, 'solid'),
    ],
  };
};

export const buildICT_DAILY_BIAS: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_DAILY_BIAS' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const bias = computeDailyBiasSeries(bars);
  const refLine: Array<number | null> = new Array(bars.length).fill(null);
  const colorValues: Array<string | null> = new Array(bars.length).fill(null);
  const markers: RenderableMarker[] = [];

  const sessions = extractSessionLevels(bars);
  let prevBias: -1 | 0 | 1 = 0;
  for (const session of sessions) {
    const b = bias[session.startIndex];
    const refVal = session.prevDayClose;
    for (let i = session.startIndex; i <= session.endIndex; i += 1) {
      refLine[i] = refVal;
      colorValues[i] = b > 0 ? bullColor : b < 0 ? bearColor : '#94a3b8';
    }
    if (b !== 0 && b !== prevBias) {
      markers.push({
        key: `dbias-${session.startIndex}`,
        index: session.startIndex,
        label: b > 0 ? 'BIAS+' : 'BIAS-',
        position: b > 0 ? 'below' : 'above',
        color: b > 0 ? bullColor : bearColor,
      });
    }
    if (b !== 0) prevBias = b;
  }

  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      {
        ...buildLineSeries('biasRef', 'Prior Close Bias', refLine, bars.length, '#94a3b8', 1.5, 'solid'),
        colorValues,
      },
    ],
    markers,
  };
};

export const buildICT_DOL: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_DOL' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const dol = computeDolSeries(bars, indicator.leftLen, indicator.rightLen);
  const colorValues: Array<string | null> = dol.map((level, i) => {
    if (level === null) return null;
    return level >= bars[i].close ? bullColor : bearColor;
  });
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      {
        ...buildLineSeries('dol', 'DOL Target', dol, bars.length, bullColor, 1.4, 'dashed'),
        colorValues,
      },
    ],
  };
};
