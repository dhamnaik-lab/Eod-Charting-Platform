import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
} from '../base';
import { getCompactIndicatorDisplayLabel } from '../catalog';
import { computeWilderAtr, detectSwings, displacementDirections } from './core';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_MAX_ACTIVE_ZONES_PER_SIDE,
} from './types';

export interface LiquiditySeries {
  bsl: Array<number | null>;
  ssl: Array<number | null>;
  eqh: Array<number | null>;
  eql: Array<number | null>;
  sweep: Array<-1 | 0 | 1>;
  liqRun: Array<-1 | 0 | 1>;
}

/**
 * Single-pass causal liquidity pool tracker (BSL/SSL, EQH/EQL, sweeps, and runs).
 *
 * Active BSL and SSL pools are bounded FIFO buffers of size 32 per side.
 * Sweeps and runs emit strictly on the triggering bar.
 */
export function computeLiquiditySeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  atrTol = 0.25,
  atrMult = ICT_DEFAULT_BODY_ATR_MULT,
): LiquiditySeries {
  const n = bars.length;
  const bsl: Array<number | null> = new Array(n).fill(null);
  const ssl: Array<number | null> = new Array(n).fill(null);
  const eqh: Array<number | null> = new Array(n).fill(null);
  const eql: Array<number | null> = new Array(n).fill(null);
  const sweep: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const liqRun: Array<-1 | 0 | 1> = new Array(n).fill(0);

  if (n === 0) {
    return { bsl, ssl, eqh, eql, sweep, liqRun };
  }

  const pivots = detectSwings(bars, leftLen, rightLen);
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const disp = displacementDirections(bars, atr, atrMult, ICT_DEFAULT_MIN_BODY_RATIO);

  let pivotCursor = 0;
  const bslPools: Array<{ price: number; pivotIndex: number }> = [];
  const sslPools: Array<{ price: number; pivotIndex: number }> = [];
  let latestEqh: number | null = null;
  let latestEql: number | null = null;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Clear raided EQH/EQL reference levels.
    if (latestEqh !== null && bar.high > latestEqh) latestEqh = null;
    if (latestEql !== null && bar.low < latestEql) latestEql = null;

    // 2. Check existing active BSL pools for sweeps or displacement runs.
    let bearSweep = false;
    let liqRunBull = false;
    let writeBsl = 0;
    for (let j = 0; j < bslPools.length; j += 1) {
      const pool = bslPools[j];
      if (bar.high > pool.price) {
        if (bar.close > pool.price && disp[i] === 1) {
          liqRunBull = true;
        } else if (bar.close <= pool.price) {
          bearSweep = true;
        }
      } else {
        bslPools[writeBsl] = pool;
        writeBsl += 1;
      }
    }
    bslPools.length = writeBsl;

    // 3. Check existing active SSL pools for sweeps or displacement runs.
    let bullSweep = false;
    let liqRunBear = false;
    let writeSsl = 0;
    for (let j = 0; j < sslPools.length; j += 1) {
      const pool = sslPools[j];
      if (bar.low < pool.price) {
        if (bar.close < pool.price && disp[i] === -1) {
          liqRunBear = true;
        } else if (bar.close >= pool.price) {
          bullSweep = true;
        }
      } else {
        sslPools[writeSsl] = pool;
        writeSsl += 1;
      }
    }
    sslPools.length = writeSsl;

    // 4. Record sweep / run directions on bar i.
    if (bullSweep && !bearSweep) {
      sweep[i] = 1;
    } else if (bearSweep && !bullSweep) {
      sweep[i] = -1;
    } else if (bullSweep && bearSweep) {
      sweep[i] = bar.close >= bar.open ? 1 : -1;
    }

    if (liqRunBull && !liqRunBear) {
      liqRun[i] = 1;
    } else if (liqRunBear && !liqRunBull) {
      liqRun[i] = -1;
    }

    // 5. Absorb pivots confirmed on bar i and cluster EQH/EQL within atrTol * ATR.
    const atrVal = atr[i];
    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmIndex === i) {
      const p = pivots[pivotCursor];
      pivotCursor += 1;
      if (p.kind === 'high') {
        if (atrVal !== null && Number.isFinite(atrVal) && atrVal > 0) {
          for (let j = 0; j < bslPools.length; j += 1) {
            if (Math.abs(bslPools[j].price - p.price) <= atrTol * atrVal) {
              latestEqh = Math.max(bslPools[j].price, p.price);
            }
          }
        }
        bslPools.push({ price: p.price, pivotIndex: p.pivotIndex });
        if (bslPools.length > ICT_MAX_ACTIVE_ZONES_PER_SIDE) {
          bslPools.shift();
        }
      } else {
        if (atrVal !== null && Number.isFinite(atrVal) && atrVal > 0) {
          for (let j = 0; j < sslPools.length; j += 1) {
            if (Math.abs(sslPools[j].price - p.price) <= atrTol * atrVal) {
              latestEql = Math.min(sslPools[j].price, p.price);
            }
          }
        }
        sslPools.push({ price: p.price, pivotIndex: p.pivotIndex });
        if (sslPools.length > ICT_MAX_ACTIVE_ZONES_PER_SIDE) {
          sslPools.shift();
        }
      }
    }

    // 6. Emit active liquidity reference levels.
    bsl[i] = bslPools.length ? bslPools[bslPools.length - 1].price : null;
    ssl[i] = sslPools.length ? sslPools[sslPools.length - 1].price : null;
    eqh[i] = latestEqh;
    eql[i] = latestEql;
  }

  return { bsl, ssl, eqh, eql, sweep, liqRun };
}

function liquidityMarkers(
  values: ReadonlyArray<-1 | 0 | 1>,
  keyPrefix: string,
  bullLabel: string,
  bearLabel: string,
  bullColor: string,
  bearColor: string,
): RenderableMarker[] {
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === 1) {
      markers.push({
        key: `${keyPrefix}-bull-${i}`,
        index: i,
        label: bullLabel,
        position: 'below',
        color: bullColor,
      });
    } else if (v === -1) {
      markers.push({
        key: `${keyPrefix}-bear-${i}`,
        index: i,
        label: bearLabel,
        position: 'above',
        color: bearColor,
      });
    }
  }
  return markers;
}

export const buildICT_LIQUIDITY: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_LIQUIDITY' }>
> = (bars, indicator) => {
  const bslColor = indicator.bslColor ?? '#ef5350';
  const sslColor = indicator.sslColor ?? '#26a69a';
  const series = computeLiquiditySeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrTol,
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('bsl', 'BSL', series.bsl, bars.length, bslColor, 1.2, 'dashed'),
      buildLineSeries('ssl', 'SSL', series.ssl, bars.length, sslColor, 1.2, 'dashed'),
      buildLineSeries('eqh', 'EQH', series.eqh, bars.length, '#ff9f43', 1.2, 'dotted'),
      buildLineSeries('eql', 'EQL', series.eql, bars.length, '#5dafff', 1.2, 'dotted'),
    ],
  };
};

export const buildICT_LIQUIDITY_SWEEP: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_LIQUIDITY_SWEEP' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeLiquiditySeries(bars, indicator.leftLen, indicator.rightLen);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('bsl', 'BSL', series.bsl, bars.length, bearColor, 1, 'dotted'),
      buildLineSeries('ssl', 'SSL', series.ssl, bars.length, bullColor, 1, 'dotted'),
    ],
    markers: liquidityMarkers(series.sweep, 'swp', 'SWP+', 'SWP-', bullColor, bearColor),
  };
};

export const buildICT_LIQUIDITY_RUN: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_LIQUIDITY_RUN' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#22c55e';
  const bearColor = indicator.bearColor ?? '#ef4444';
  const series = computeLiquiditySeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    0.25,
    indicator.atrMult,
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('bsl', 'BSL', series.bsl, bars.length, bearColor, 1, 'dotted'),
      buildLineSeries('ssl', 'SSL', series.ssl, bars.length, bullColor, 1, 'dotted'),
    ],
    markers: liquidityMarkers(series.liqRun, 'run', 'RUN+', 'RUN-', bullColor, bearColor),
  };
};
