import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableMarker,
  type RenderableZone,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { computeWilderAtr, displacementDirections } from '../core';
import { computeLiquiditySeries } from '../liquidity';
import { computeMarketStructureSeries } from '../market-structure';
import { computePremiumDiscountSeries } from '../range-pricing';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_EPSILON,
  type IctZone,
} from '../types';

const MAX_MSS_BARS = 12;
const MAX_FVG_WAIT_BARS = 20;
const FVG_MIN_ATR_MULT = 0.25;

function sortZones(zones: IctZone[]): IctZone[] {
  zones.sort((a, b) => {
    if (a.startIndex !== b.startIndex) return a.startIndex - b.startIndex;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return zones;
}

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

export interface Model2022Series {
  signal: Array<-1 | 0 | 1>;
  zones: IctZone[];
  bsl: Array<number | null>;
  ssl: Array<number | null>;
}

/**
 * Causal ICT 2022 Mentorship Model state machine:
 * 1. Liquidity sweep (SSL for long, BSL for short)
 * 2. Opposing displacement MSS/shift within 12 bars
 * 3. Fresh 3-bar FVG formed in the displacement leg
 * 4. First retracement touch into the FVG in Discount (long) or Premium (short)
 */
export function computeModel2022Series(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  atrMult = ICT_DEFAULT_BODY_ATR_MULT,
): Model2022Series {
  const n = bars.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { signal, zones: [], bsl: [], ssl: [] };

  const liq = computeLiquiditySeries(bars, leftLen, rightLen, 0.25, atrMult);
  const ms = computeMarketStructureSeries(bars, leftLen, rightLen, atrMult);
  const pd = computePremiumDiscountSeries(bars, leftLen, rightLen);
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const disp = displacementDirections(bars, atr, atrMult, ICT_DEFAULT_MIN_BODY_RATIO);

  const archived: IctZone[] = [];
  let recentBullFvg: IctZone | null = null;
  let recentBearFvg: IctZone | null = null;

  let bullStage: 0 | 1 | 2 = 0;
  let bullSweepBar = -1;
  let bullMssBar = -1;
  let bullFvg: IctZone | null = null;

  let bearStage: 0 | 1 | 2 = 0;
  let bearSweepBar = -1;
  let bearMssBar = -1;
  let bearFvg: IctZone | null = null;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];
    let bullSignal = false;
    let bearSignal = false;

    // 1. Check Stage 2 active FVG entry or invalidation/expiry.
    if (bullStage === 2 && bullFvg !== null && bullFvg.startIndex < i) {
      if (bar.close < bullFvg.bottom || i - bullMssBar > MAX_FVG_WAIT_BARS) {
        bullFvg.state = bar.close < bullFvg.bottom ? 'inverted' : 'mitigated';
        bullFvg.endIndex = i;
        archived.push(bullFvg);
        bullFvg = null;
        bullStage = 0;
      } else if (bar.low <= bullFvg.top && bar.close >= bullFvg.bottom && pd.pdZone[i] <= 0) {
        bullSignal = true;
        bullFvg.state = 'mitigated';
        bullFvg.endIndex = i;
        archived.push(bullFvg);
        bullFvg = null;
        bullStage = 0;
      } else {
        bullFvg.endIndex = i;
      }
    }

    if (bearStage === 2 && bearFvg !== null && bearFvg.startIndex < i) {
      if (bar.close > bearFvg.top || i - bearMssBar > MAX_FVG_WAIT_BARS) {
        bearFvg.state = bar.close > bearFvg.top ? 'inverted' : 'mitigated';
        bearFvg.endIndex = i;
        archived.push(bearFvg);
        bearFvg = null;
        bearStage = 0;
      } else if (bar.high >= bearFvg.bottom && bar.close <= bearFvg.top && pd.pdZone[i] >= 0) {
        bearSignal = true;
        bearFvg.state = 'mitigated';
        bearFvg.endIndex = i;
        archived.push(bearFvg);
        bearFvg = null;
        bearStage = 0;
      } else {
        bearFvg.endIndex = i;
      }
    }

    // 2. Detect fresh 3-bar FVG on bar i.
    let newBullFvg: IctZone | null = null;
    let newBearFvg: IctZone | null = null;
    const atrVal = atr[i];
    if (i >= 2 && atrVal !== null && Number.isFinite(atrVal) && atrVal > 0) {
      const prev2 = bars[i - 2];
      const bullGap = bar.low - prev2.high;
      if (bullGap > ICT_EPSILON && bullGap >= FVG_MIN_ATR_MULT * atrVal) {
        newBullFvg = {
          id: `m2022-bull-${i}`,
          zoneType: '2022',
          direction: 1,
          startIndex: i,
          endIndex: i,
          top: bar.low,
          bottom: prev2.high,
          midline: (bar.low + prev2.high) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        };
        recentBullFvg = newBullFvg;
      }
      const bearGap = prev2.low - bar.high;
      if (bearGap > ICT_EPSILON && bearGap >= FVG_MIN_ATR_MULT * atrVal) {
        newBearFvg = {
          id: `m2022-bear-${i}`,
          zoneType: '2022',
          direction: -1,
          startIndex: i,
          endIndex: i,
          top: prev2.low,
          bottom: bar.high,
          midline: (prev2.low + bar.high) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        };
        recentBearFvg = newBearFvg;
      }
    }

    // 3. Advance Stage 1 -> Stage 2 and attach displacement FVG.
    const bullShift = ms.mss[i] === 1 || ((ms.bos[i] === 1 || ms.choch[i] === 1) && disp[i] === 1);
    if (bullStage === 1) {
      if (i - bullSweepBar > MAX_MSS_BARS) {
        bullStage = 0;
      } else if (bullShift) {
        bullStage = 2;
        bullMssBar = i;
        if (newBullFvg !== null) {
          bullFvg = { ...newBullFvg, id: `m2022-bull-${i}`, startIndex: i, endIndex: i };
        } else if (
          recentBullFvg !== null
          && i - recentBullFvg.startIndex <= 3
          && bar.close >= recentBullFvg.bottom
        ) {
          bullFvg = { ...recentBullFvg, id: `m2022-bull-${i}`, startIndex: i, endIndex: i };
        }
      }
    } else if (bullStage === 2 && bullFvg === null) {
      if (newBullFvg !== null && i - bullMssBar <= 3) {
        bullFvg = { ...newBullFvg, id: `m2022-bull-${i}`, startIndex: i, endIndex: i };
      } else if (i - bullMssBar > 3) {
        bullStage = 0;
      }
    }

    const bearShift = ms.mss[i] === -1 || ((ms.bos[i] === -1 || ms.choch[i] === -1) && disp[i] === -1);
    if (bearStage === 1) {
      if (i - bearSweepBar > MAX_MSS_BARS) {
        bearStage = 0;
      } else if (bearShift) {
        bearStage = 2;
        bearMssBar = i;
        if (newBearFvg !== null) {
          bearFvg = { ...newBearFvg, id: `m2022-bear-${i}`, startIndex: i, endIndex: i };
        } else if (
          recentBearFvg !== null
          && i - recentBearFvg.startIndex <= 3
          && bar.close <= recentBearFvg.top
        ) {
          bearFvg = { ...recentBearFvg, id: `m2022-bear-${i}`, startIndex: i, endIndex: i };
        }
      }
    } else if (bearStage === 2 && bearFvg === null) {
      if (newBearFvg !== null && i - bearMssBar <= 3) {
        bearFvg = { ...newBearFvg, id: `m2022-bear-${i}`, startIndex: i, endIndex: i };
      } else if (i - bearMssBar > 3) {
        bearStage = 0;
      }
    }

    // 4. Arm Stage 1 on fresh liquidity sweep.
    if (liq.sweep[i] === 1 && bullStage === 0) {
      bullStage = 1;
      bullSweepBar = i;
    }
    if (liq.sweep[i] === -1 && bearStage === 0) {
      bearStage = 1;
      bearSweepBar = i;
    }

    // 5. Emit deterministic signal.
    if (bullSignal && !bearSignal) {
      signal[i] = 1;
    } else if (bearSignal && !bullSignal) {
      signal[i] = -1;
    } else if (bullSignal && bearSignal) {
      signal[i] = bar.close >= bar.open ? 1 : -1;
    }
  }

  if (bullFvg !== null) archived.push(bullFvg);
  if (bearFvg !== null) archived.push(bearFvg);

  return {
    signal,
    zones: sortZones(archived),
    bsl: liq.bsl,
    ssl: liq.ssl,
  };
}

export const buildICT_MODEL_2022: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_MODEL_2022' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computeModel2022Series(bars, indicator.leftLen, indicator.rightLen, indicator.atrMult);
  const zones: RenderableZone[] = series.zones.map((z) => {
    const base = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    return {
      id: z.id,
      startIndex: z.startIndex,
      endIndex: z.endIndex,
      top: z.top,
      bottom: z.bottom,
      fillColor: withAlpha(base, isActive ? 0.2 : 0.08),
      borderColor: withAlpha(base, isActive ? 0.7 : 0.3),
      midlinePrice: z.midline,
      midlineColor: withAlpha('#f4d35e', isActive ? 0.85 : 0.35),
      label: '2022',
      state: z.state,
    };
  });
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.signal.length; i += 1) {
    if (series.signal[i] === 1) {
      markers.push({
        key: `m2022-b-${i}`,
        index: i,
        label: '2022 B',
        position: 'below',
        color: bullColor,
        title: 'ICT 2022 Bullish Entry',
      });
    } else if (series.signal[i] === -1) {
      markers.push({
        key: `m2022-s-${i}`,
        index: i,
        label: '2022 S',
        position: 'above',
        color: bearColor,
        title: 'ICT 2022 Bearish Entry',
      });
    }
  }
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('bslTarget', 'BSL Target', series.bsl, bars.length, bullColor, 1, 'dashed'),
      buildLineSeries('sslTarget', 'SSL Target', series.ssl, bars.length, bearColor, 1, 'dashed'),
    ],
    zones,
    markers,
  };
};
