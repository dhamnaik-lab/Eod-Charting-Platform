import type { ChartIndicator, OHLCBar } from '@/engine/types';
import type {
  IndicatorBuilder,
  RenderableMarker,
  RenderableZone,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { computeBlockSuite } from '../blocks';
import { computeWilderAtr, displacementDirections } from '../core';
import { computeImbalanceSuite } from '../imbalances';
import { computeMarketStructureSeries } from '../market-structure';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_EPSILON,
  type IctZone,
} from '../types';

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

export interface OteSeries {
  signal: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal ICT Optimal Trade Entry (OTE): anchors on a confirmed displacement
 * BOS/CHoCH leg, projects the `[fibLow, fibHigh]` (default 62%–79%) retracement
 * zone with a dashed 70.5% sweet-spot midline, and signals the first pullback
 * aligned with an active FVG, OB, or confirming close.
 */
export function computeOteSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  fibLow = 0.62,
  fibHigh = 0.79,
): OteSeries {
  const n = bars.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { signal, zones: [] };

  const ms = computeMarketStructureSeries(bars, leftLen, rightLen, ICT_DEFAULT_BODY_ATR_MULT);
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const disp = displacementDirections(bars, atr, ICT_DEFAULT_BODY_ATR_MULT, ICT_DEFAULT_MIN_BODY_RATIO);
  const imb = computeImbalanceSuite(bars, 0.25, 50, 'close');
  const blocks = computeBlockSuite(bars, leftLen, rightLen, ICT_DEFAULT_BODY_ATR_MULT, 'close');

  const midRatio = fibLow <= 0.705 && 0.705 <= fibHigh ? 0.705 : (fibLow + fibHigh) * 0.5;
  let activeOte: IctZone | null = null;
  const archivedOtes: IctZone[] = [];
  let oteFired = false;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Check active OTE pullback or invalidation.
    if (activeOte !== null && activeOte.startIndex < i) {
      if (activeOte.direction === 1) {
        if (bar.close < activeOte.bottom) {
          activeOte.state = 'inverted';
          activeOte.endIndex = i;
          activeOte.invertedIndex = i;
          archivedOtes.push(activeOte);
          activeOte = null;
        } else if (
          !oteFired
          && bar.low <= activeOte.top
          && bar.high >= activeOte.bottom
          && bar.close >= activeOte.bottom
          && (imb.fvgRetest[i] === 1 || blocks.obRetest[i] === 1 || bar.close > bar.open)
        ) {
          signal[i] = 1;
          oteFired = true;
          activeOte.state = 'mitigated';
          activeOte.endIndex = i;
          activeOte.mitigatedIndex = i;
          archivedOtes.push(activeOte);
          activeOte = null;
        } else {
          activeOte.endIndex = i;
        }
      } else {
        if (bar.close > activeOte.top) {
          activeOte.state = 'inverted';
          activeOte.endIndex = i;
          activeOte.invertedIndex = i;
          archivedOtes.push(activeOte);
          activeOte = null;
        } else if (
          !oteFired
          && bar.high >= activeOte.bottom
          && bar.low <= activeOte.top
          && bar.close <= activeOte.top
          && (imb.fvgRetest[i] === -1 || blocks.obRetest[i] === -1 || bar.close < bar.open)
        ) {
          signal[i] = -1;
          oteFired = true;
          activeOte.state = 'mitigated';
          activeOte.endIndex = i;
          activeOte.mitigatedIndex = i;
          archivedOtes.push(activeOte);
          activeOte = null;
        } else {
          activeOte.endIndex = i;
        }
      }
    }

    // 2. Anchor new OTE zone on displacement BOS/CHoCH.
    const breakDir: -1 | 0 | 1 = ms.bos[i] !== 0 ? ms.bos[i] : ms.choch[i];
    if (breakDir !== 0 && disp[i] === breakDir) {
      if (breakDir === 1) {
        const legLow = ms.swingLow[i];
        const legHigh = bar.high;
        if (legLow !== null && legHigh - legLow > ICT_EPSILON) {
          if (activeOte !== null) {
            activeOte.state = 'mitigated';
            activeOte.endIndex = i;
            archivedOtes.push(activeOte);
          }
          const span = legHigh - legLow;
          activeOte = {
            id: `ote-bull-${i}`,
            zoneType: 'OTE',
            direction: 1,
            startIndex: i,
            endIndex: i,
            top: legHigh - fibLow * span,
            bottom: legHigh - fibHigh * span,
            midline: legHigh - midRatio * span,
            state: 'active',
            mitigatedIndex: null,
            invertedIndex: null,
          };
          oteFired = false;
        }
      } else {
        const legHigh = ms.swingHigh[i];
        const legLow = bar.low;
        if (legHigh !== null && legHigh - legLow > ICT_EPSILON) {
          if (activeOte !== null) {
            activeOte.state = 'mitigated';
            activeOte.endIndex = i;
            archivedOtes.push(activeOte);
          }
          const span = legHigh - legLow;
          activeOte = {
            id: `ote-bear-${i}`,
            zoneType: 'OTE',
            direction: -1,
            startIndex: i,
            endIndex: i,
            top: legLow + fibHigh * span,
            bottom: legLow + fibLow * span,
            midline: legLow + midRatio * span,
            state: 'active',
            mitigatedIndex: null,
            invertedIndex: null,
          };
          oteFired = false;
        }
      }
    }
  }

  if (activeOte !== null) archivedOtes.push(activeOte);

  return { signal, zones: sortZones(archivedOtes) };
}

export const buildICT_OTE: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_OTE' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const sweetSpotColor = indicator.sweetSpotColor ?? '#f4d35e';
  const series = computeOteSeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.fibLow,
    indicator.fibHigh,
  );
  const zones: RenderableZone[] = series.zones.map((z) => {
    const base = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    return {
      id: z.id,
      startIndex: z.startIndex,
      endIndex: z.endIndex,
      top: z.top,
      bottom: z.bottom,
      fillColor: withAlpha(base, isActive ? 0.18 : 0.08),
      borderColor: withAlpha(base, isActive ? 0.65 : 0.28),
      midlinePrice: z.midline,
      midlineColor: withAlpha(sweetSpotColor, isActive ? 0.9 : 0.35),
      label: 'OTE',
      state: z.state,
    };
  });
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.signal.length; i += 1) {
    if (series.signal[i] === 1) {
      markers.push({
        key: `ote-b-${i}`,
        index: i,
        label: 'OTE B',
        position: 'below',
        color: bullColor,
        title: 'OTE Bullish Pullback',
      });
    } else if (series.signal[i] === -1) {
      markers.push({
        key: `ote-s-${i}`,
        index: i,
        label: 'OTE S',
        position: 'above',
        color: bearColor,
        title: 'OTE Bearish Pullback',
      });
    }
  }
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones,
    markers,
  };
};
