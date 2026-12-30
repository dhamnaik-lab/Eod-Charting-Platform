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
} from './types';

export interface MarketStructurePivotLabel {
  index: number;
  pivotIndex: number;
  kind: 'high' | 'low';
  label: 'SH' | 'HH' | 'LH' | 'SL' | 'HL' | 'LL';
  price: number;
}

export interface MarketStructureSeries {
  msBias: Array<-1 | 0 | 1>;
  bos: Array<-1 | 0 | 1>;
  choch: Array<-1 | 0 | 1>;
  mss: Array<-1 | 0 | 1>;
  swingHigh: Array<number | null>;
  swingLow: Array<number | null>;
  pivotLabels: MarketStructurePivotLabel[];
}

/**
 * Single-pass causal market structure evaluator (HH/HL/LH/LL, BOS, CHoCH, MSS).
 *
 * Swings are absorbed strictly on `confirmIndex === i`. Breaks trigger on bar closes
 * beyond the latest unbroken confirmed swing high/low. On an outside bar closing past
 * both sides, `close >= open` selects bullish else bearish deterministically.
 */
export function computeMarketStructureSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  atrMult = ICT_DEFAULT_BODY_ATR_MULT,
  atrPeriod = ICT_DEFAULT_ATR_PERIOD,
  minBodyRatio = ICT_DEFAULT_MIN_BODY_RATIO,
): MarketStructureSeries {
  const n = bars.length;
  const msBias: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const bos: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const choch: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const mss: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const swingHigh: Array<number | null> = new Array(n).fill(null);
  const swingLow: Array<number | null> = new Array(n).fill(null);
  const pivotLabels: MarketStructurePivotLabel[] = [];

  if (n === 0) {
    return { msBias, bos, choch, mss, swingHigh, swingLow, pivotLabels };
  }

  const pivots = detectSwings(bars, leftLen, rightLen);
  const atr = computeWilderAtr(bars, atrPeriod);
  const disp = displacementDirections(bars, atr, atrMult, minBodyRatio);

  let pivotCursor = 0;
  let lastHigh: { price: number; pivotIndex: number; broken: boolean } | null = null;
  let lastLow: { price: number; pivotIndex: number; broken: boolean } | null = null;
  let prevHighPrice: number | null = null;
  let prevLowPrice: number | null = null;
  let bias: -1 | 0 | 1 = 0;

  for (let i = 0; i < n; i += 1) {
    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmIndex === i) {
      const p = pivots[pivotCursor];
      pivotCursor += 1;
      if (p.kind === 'high') {
        const label: MarketStructurePivotLabel['label'] =
          prevHighPrice === null ? 'SH' : p.price > prevHighPrice ? 'HH' : 'LH';
        prevHighPrice = p.price;
        lastHigh = { price: p.price, pivotIndex: p.pivotIndex, broken: false };
        pivotLabels.push({ index: i, pivotIndex: p.pivotIndex, kind: 'high', label, price: p.price });
      } else {
        const label: MarketStructurePivotLabel['label'] =
          prevLowPrice === null ? 'SL' : p.price > prevLowPrice ? 'HL' : 'LL';
        prevLowPrice = p.price;
        lastLow = { price: p.price, pivotIndex: p.pivotIndex, broken: false };
        pivotLabels.push({ index: i, pivotIndex: p.pivotIndex, kind: 'low', label, price: p.price });
      }
    }

    const bar = bars[i];
    let bullBreak = lastHigh !== null && !lastHigh.broken && bar.close > lastHigh.price;
    let bearBreak = lastLow !== null && !lastLow.broken && bar.close < lastLow.price;
    if (bullBreak && bearBreak) {
      if (bar.close >= bar.open) {
        bearBreak = false;
      } else {
        bullBreak = false;
      }
    }

    if (bullBreak && lastHigh) {
      lastHigh.broken = true;
      if (bias === -1) {
        choch[i] = 1;
        if (disp[i] === 1) mss[i] = 1;
      } else {
        bos[i] = 1;
      }
      bias = 1;
    } else if (bearBreak && lastLow) {
      lastLow.broken = true;
      if (bias === 1) {
        choch[i] = -1;
        if (disp[i] === -1) mss[i] = -1;
      } else {
        bos[i] = -1;
      }
      bias = -1;
    }

    msBias[i] = bias;
    swingHigh[i] = lastHigh ? lastHigh.price : null;
    swingLow[i] = lastLow ? lastLow.price : null;
  }

  return { msBias, bos, choch, mss, swingHigh, swingLow, pivotLabels };
}

export interface CisdSeries {
  cisd: Array<-1 | 0 | 1>;
  bullLevel: Array<number | null>;
  bearLevel: Array<number | null>;
}

/**
 * Change in State of Delivery (CISD).
 *
 * Tracks consecutive bullish/bearish delivery runs of length `>= minRun`. When a
 * bar closes beyond the prior unbroken opposing delivery run's opening price, CISD
 * fires strictly on that closing bar and clears the consumed level.
 */
export function computeCisdSeries(bars: readonly OHLCBar[], minRun = 2): CisdSeries {
  const n = bars.length;
  const cisd: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const bullLevel: Array<number | null> = new Array(n).fill(null);
  const bearLevel: Array<number | null> = new Array(n).fill(null);
  const required = Math.max(1, Math.floor(minRun));

  let bullRunLen = 0;
  let bullRunOpen: number | null = null;
  let bearRunLen = 0;
  let bearRunOpen: number | null = null;
  let activeBullRunOpen: number | null = null;
  let activeBearRunOpen: number | null = null;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Evaluate flips strictly against PRIOR active opposing run open.
    if (bar.close > bar.open && activeBearRunOpen !== null && bar.close > activeBearRunOpen) {
      cisd[i] = 1;
      activeBearRunOpen = null;
    } else if (bar.close < bar.open && activeBullRunOpen !== null && bar.close < activeBullRunOpen) {
      cisd[i] = -1;
      activeBullRunOpen = null;
    }

    // 2. Update consecutive directional run state with the closed bar.
    if (bar.close > bar.open) {
      if (bullRunLen === 0) bullRunOpen = bar.open;
      bullRunLen += 1;
      bearRunLen = 0;
      bearRunOpen = null;
      if (bullRunLen >= required && bullRunOpen !== null) {
        activeBullRunOpen = bullRunOpen;
      }
    } else if (bar.close < bar.open) {
      if (bearRunLen === 0) bearRunOpen = bar.open;
      bearRunLen += 1;
      bullRunLen = 0;
      bullRunOpen = null;
      if (bearRunLen >= required && bearRunOpen !== null) {
        activeBearRunOpen = bearRunOpen;
      }
    } else {
      bullRunLen = 0;
      bullRunOpen = null;
      bearRunLen = 0;
      bearRunOpen = null;
    }

    bullLevel[i] = activeBullRunOpen;
    bearLevel[i] = activeBearRunOpen;
  }

  return { cisd, bullLevel, bearLevel };
}

function eventMarkers(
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

export const buildICT_MARKET_STRUCTURE: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_MARKET_STRUCTURE' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeMarketStructureSeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrMult,
  );
  const markers: RenderableMarker[] = series.pivotLabels.map((p) => ({
    key: `ms-piv-${p.kind}-${p.pivotIndex}`,
    index: p.index,
    label: p.label,
    position: p.kind === 'high' ? 'above' : 'below',
    color: p.kind === 'high' ? bearColor : bullColor,
    title: `${p.label} confirmed @ ${p.price.toFixed(2)}`,
  }));
  markers.push(
    ...eventMarkers(series.bos, 'ms-bos', 'BOS', 'BOS', bullColor, bearColor),
    ...eventMarkers(series.choch, 'ms-choch', 'CHoCH', 'CHoCH', '#f4d35e', '#f4d35e'),
    ...eventMarkers(series.mss, 'ms-mss', 'MSS+', 'MSS-', '#22c55e', '#ef4444'),
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('swingHigh', 'Swing High', series.swingHigh, bars.length, bearColor, 1, 'dashed'),
      buildLineSeries('swingLow', 'Swing Low', series.swingLow, bars.length, bullColor, 1, 'dashed'),
    ],
    markers,
  };
};

export const buildICT_BOS: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_BOS' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeMarketStructureSeries(bars, indicator.leftLen, indicator.rightLen);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('swingHigh', 'Swing High', series.swingHigh, bars.length, bearColor, 1, 'dotted'),
      buildLineSeries('swingLow', 'Swing Low', series.swingLow, bars.length, bullColor, 1, 'dotted'),
    ],
    markers: eventMarkers(series.bos, 'bos', 'BOS+', 'BOS-', bullColor, bearColor),
  };
};

export const buildICT_CHOCH: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_CHOCH' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeMarketStructureSeries(bars, indicator.leftLen, indicator.rightLen);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('swingHigh', 'Swing High', series.swingHigh, bars.length, bearColor, 1, 'dotted'),
      buildLineSeries('swingLow', 'Swing Low', series.swingLow, bars.length, bullColor, 1, 'dotted'),
    ],
    markers: eventMarkers(series.choch, 'choch', 'CHoCH+', 'CHoCH-', bullColor, bearColor),
  };
};

export const buildICT_MSS: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_MSS' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#22c55e';
  const bearColor = indicator.bearColor ?? '#ef4444';
  const series = computeMarketStructureSeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrMult,
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('swingHigh', 'Swing High', series.swingHigh, bars.length, bearColor, 1, 'dashed'),
      buildLineSeries('swingLow', 'Swing Low', series.swingLow, bars.length, bullColor, 1, 'dashed'),
    ],
    markers: eventMarkers(series.mss, 'mss', 'MSS+', 'MSS-', bullColor, bearColor),
  };
};

export const buildICT_CISD: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_CISD' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeCisdSeries(bars, indicator.minRun);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('bullOpen', 'CISD Bull Open', series.bullLevel, bars.length, bullColor, 1, 'dotted'),
      buildLineSeries('bearOpen', 'CISD Bear Open', series.bearLevel, bars.length, bearColor, 1, 'dotted'),
    ],
    markers: eventMarkers(series.cisd, 'cisd', 'CISD+', 'CISD-', bullColor, bearColor),
  };
};

export const buildICT_DISPLACEMENT: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_DISPLACEMENT' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const atr = computeWilderAtr(bars, indicator.atrPeriod);
  const dirs = displacementDirections(bars, atr, indicator.atrMult, indicator.minBodyRatio);
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    markers: eventMarkers(dirs, 'disp', 'DISP+', 'DISP-', bullColor, bearColor),
  };
};
