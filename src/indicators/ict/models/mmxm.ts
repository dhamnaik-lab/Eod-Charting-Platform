import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
  type RenderableZone,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { computeBlockSuite } from '../blocks';
import { computeImbalanceSuite } from '../imbalances';
import { computeLiquiditySeries } from '../liquidity';
import { computeCisdSeries, computeMarketStructureSeries } from '../market-structure';
import {
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_RIGHT_LEN,
  type IctZone,
} from '../types';

function withAlpha(color: string, alpha: number): string {
  const trimmed = color.trim();
  if (/^#([0-9a-fA-F]{6})$/.test(trimmed)) {
    const r = Number.parseInt(trimmed.slice(1, 3), 16);
    const g = Number.parseInt(trimmed.slice(3, 5), 16);
    const b = Number.parseInt(trimmed.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return trimmed;
}

export interface MmxmSeries {
  mmbm: Array<0 | 1>;
  mmsm: Array<-1 | 0>;
  buyZones: IctZone[];
  sellZones: IctZone[];
  htfEq: Array<number | null>;
}

/**
 * Causal ICT Market Maker Buy & Sell Models (MMBM / MMSM):
 * 1. Original Consolidation tracked on closed synthetic HTF buckets (`htfMult` bars)
 * 2. Arrival into HTF Discount (MMBM) or Premium (MMSM)
 * 3. Smart Money Reversal (MSS / CISD / Sweep + break)
 * 4. Retracement into active FVG or Order Block on the buy/sell curve
 */
export function computeMmxmSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  htfMult = 4,
): MmxmSeries {
  const n = bars.length;
  const mmbm: Array<0 | 1> = new Array(n).fill(0);
  const mmsm: Array<-1 | 0> = new Array(n).fill(0);
  const htfEq: Array<number | null> = new Array(n).fill(null);
  const buyZones: IctZone[] = [];
  const sellZones: IctZone[] = [];
  if (n === 0) return { mmbm, mmsm, buyZones, sellZones, htfEq };

  const mult = Math.max(2, Math.floor(htfMult));
  const liq = computeLiquiditySeries(bars, leftLen, rightLen, 0.25, ICT_DEFAULT_BODY_ATR_MULT);
  const ms = computeMarketStructureSeries(bars, leftLen, rightLen, ICT_DEFAULT_BODY_ATR_MULT);
  const cisd = computeCisdSeries(bars, 2);
  const imb = computeImbalanceSuite(bars, 0.25, 50, 'close');
  const blocks = computeBlockSuite(bars, leftLen, rightLen, ICT_DEFAULT_BODY_ATR_MULT, 'close');

  const closedBuckets: Array<{ high: number; low: number }> = [];
  let bucketHigh = Number.NEGATIVE_INFINITY;
  let bucketLow = Number.POSITIVE_INFINITY;
  let bucketCount = 0;

  let buyStage: 0 | 1 | 2 = 0;
  let buyStageBar = -1;
  let buySawSweep = false;
  let buyOrigTarget = 0;
  let buySmrLow = 0;

  let sellStage: 0 | 1 | 2 = 0;
  let sellStageBar = -1;
  let sellSawSweep = false;
  let sellOrigTarget = 0;
  let sellSmrHigh = 0;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // Closed synthetic HTF bucket update (strictly causal).
    if (bucketCount === 0) {
      bucketHigh = bar.high;
      bucketLow = bar.low;
    } else {
      if (bar.high > bucketHigh) bucketHigh = bar.high;
      if (bar.low < bucketLow) bucketLow = bar.low;
    }
    bucketCount += 1;
    if (bucketCount === mult) {
      closedBuckets.push({ high: bucketHigh, low: bucketLow });
      if (closedBuckets.length > 4) closedBuckets.shift();
      bucketCount = 0;
    }

    let curHtfEq: number | null = null;
    const lastClosed = closedBuckets.length > 0 ? closedBuckets[closedBuckets.length - 1] : null;
    if (closedBuckets.length > 0) {
      let rh = Number.NEGATIVE_INFINITY;
      let rl = Number.POSITIVE_INFINITY;
      for (let b = 0; b < closedBuckets.length; b += 1) {
        if (closedBuckets[b].high > rh) rh = closedBuckets[b].high;
        if (closedBuckets[b].low < rl) rl = closedBuckets[b].low;
      }
      curHtfEq = (rh + rl) * 0.5;
    }
    htfEq[i] = curHtfEq;

    // Market Maker Buy Model (MMBM).
    if (buyStage === 2) {
      if (i - buyStageBar > 15 || bar.close < buySmrLow) {
        buyStage = 0;
      } else if (imb.fvgRetest[i] === 1 || blocks.obRetest[i] === 1) {
        mmbm[i] = 1;
        if (buyOrigTarget > bar.low) {
          buyZones.push({
            id: `mmbm-${i}`,
            zoneType: 'MMBM',
            direction: 1,
            startIndex: i,
            endIndex: i,
            top: buyOrigTarget,
            bottom: bar.low,
            midline: (buyOrigTarget + bar.low) * 0.5,
            state: 'mitigated',
            mitigatedIndex: i,
            invertedIndex: null,
          });
        }
        buyStage = 0;
      }
    } else if (buyStage === 1) {
      if (i - buyStageBar > 20) {
        buyStage = 0;
      } else {
        if (liq.sweep[i] === 1) buySawSweep = true;
        const smr =
          ms.mss[i] === 1
          || cisd.cisd[i] === 1
          || (buySawSweep && (ms.bos[i] === 1 || ms.choch[i] === 1));
        if (smr) {
          buyStage = 2;
          buyStageBar = i;
          buySmrLow = bar.low;
        }
      }
    } else if (curHtfEq !== null && lastClosed !== null && bar.low < curHtfEq) {
      buyStage = 1;
      buyStageBar = i;
      buySawSweep = liq.sweep[i] === 1;
      buyOrigTarget = lastClosed.high;
    }

    // Market Maker Sell Model (MMSM).
    if (sellStage === 2) {
      if (i - sellStageBar > 15 || bar.close > sellSmrHigh) {
        sellStage = 0;
      } else if (imb.fvgRetest[i] === -1 || blocks.obRetest[i] === -1) {
        mmsm[i] = -1;
        if (bar.high > sellOrigTarget) {
          sellZones.push({
            id: `mmsm-${i}`,
            zoneType: 'MMSM',
            direction: -1,
            startIndex: i,
            endIndex: i,
            top: bar.high,
            bottom: sellOrigTarget,
            midline: (bar.high + sellOrigTarget) * 0.5,
            state: 'mitigated',
            mitigatedIndex: i,
            invertedIndex: null,
          });
        }
        sellStage = 0;
      }
    } else if (sellStage === 1) {
      if (i - sellStageBar > 20) {
        sellStage = 0;
      } else {
        if (liq.sweep[i] === -1) sellSawSweep = true;
        const smr =
          ms.mss[i] === -1
          || cisd.cisd[i] === -1
          || (sellSawSweep && (ms.bos[i] === -1 || ms.choch[i] === -1));
        if (smr) {
          sellStage = 2;
          sellStageBar = i;
          sellSmrHigh = bar.high;
        }
      }
    } else if (curHtfEq !== null && lastClosed !== null && bar.high > curHtfEq) {
      sellStage = 1;
      sellStageBar = i;
      sellSawSweep = liq.sweep[i] === -1;
      sellOrigTarget = lastClosed.low;
    }
  }

  return { mmbm, mmsm, buyZones, sellZones, htfEq };
}

export const buildICT_MMBM: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_MMBM' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const series = computeMmxmSeries(bars, indicator.leftLen, indicator.rightLen, indicator.htfMult);
  const zones: RenderableZone[] = series.buyZones.map((z) => ({
    id: z.id,
    startIndex: z.startIndex,
    endIndex: z.endIndex,
    top: z.top,
    bottom: z.bottom,
    fillColor: withAlpha(bullColor, 0.14),
    borderColor: withAlpha(bullColor, 0.55),
    label: 'MMBM',
    state: z.state,
  }));
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.mmbm.length; i += 1) {
    if (series.mmbm[i] === 1) {
      markers.push({
        key: `mmbm-${i}`,
        index: i,
        label: 'MMBM',
        position: 'below',
        color: bullColor,
        title: 'Market Maker Buy Model Entry',
      });
    }
  }
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('htfEq', 'HTF Eq (50%)', series.htfEq, bars.length, '#f4d35e', 1, 'dashed'),
    ],
    zones,
    markers,
  };
};

export const buildICT_MMSM: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_MMSM' }>> = (
  bars,
  indicator,
) => {
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeMmxmSeries(bars, indicator.leftLen, indicator.rightLen, indicator.htfMult);
  const zones: RenderableZone[] = series.sellZones.map((z) => ({
    id: z.id,
    startIndex: z.startIndex,
    endIndex: z.endIndex,
    top: z.top,
    bottom: z.bottom,
    fillColor: withAlpha(bearColor, 0.14),
    borderColor: withAlpha(bearColor, 0.55),
    label: 'MMSM',
    state: z.state,
  }));
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.mmsm.length; i += 1) {
    if (series.mmsm[i] === -1) {
      markers.push({
        key: `mmsm-${i}`,
        index: i,
        label: 'MMSM',
        position: 'above',
        color: bearColor,
        title: 'Market Maker Sell Model Entry',
      });
    }
  }
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('htfEq', 'HTF Eq (50%)', series.htfEq, bars.length, '#f4d35e', 1, 'dashed'),
    ],
    zones,
    markers,
  };
};
