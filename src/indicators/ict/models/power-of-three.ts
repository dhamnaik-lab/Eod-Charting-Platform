import type { ChartIndicator, OHLCBar } from '@/engine/types';
import type {
  IndicatorBuilder,
  RenderableMarker,
  RenderableZone,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { computeWilderAtr } from '../core';
import { ICT_DEFAULT_ATR_PERIOD, ICT_EPSILON, type IctZone } from '../types';

function parseDateKey(dateText: string): number {
  const digits = dateText.slice(0, 10).replaceAll('-', '');
  if (/^\d{8}$/.test(digits)) return Number(digits);
  return 0;
}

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

export interface Po3Series {
  signal: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal ICT Power of Three (AMD: Accumulation -> Manipulation -> Distribution).
 *
 * - Intraday charts group sessions via `dayKey` (or date fallback) matching
 *   market-clock trading days across NSE/MCX/global exchanges without hardcoded
 *   UTC offsets, skipping incomplete leading sessions (`olderBarsNotLoaded: true`).
 * - Daily charts detect tight rolling `accumBars` consolidation (`<= 3 * ATR(14)`)
 *   followed by a sweep-and-reclaim distribution bar.
 */
export function computePo3Series(
  bars: readonly OHLCBar[],
  accumBars = 6,
): Po3Series {
  const n = bars.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { signal, zones: [] };

  const accN = Math.max(2, Math.floor(accumBars));
  const useDayKey = typeof bars[0]?.dayKey === 'number' && Number.isFinite(bars[0].dayKey);
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);

  let sessionKey = 0;
  let barsInSession = 0;
  let isLeadingIncomplete = false;
  let seenMultiBarSession = false;
  let accHigh = 0;
  let accLow = 0;
  let sweptLow = false;
  let sweptHigh = false;
  let firedBull = false;
  let firedBear = false;
  let activeAccZone: IctZone | null = null;
  const archivedZones: IctZone[] = [];

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];
    const key = useDayKey ? (bar.dayKey ?? 0) : parseDateKey(bar.date);

    if (i === 0 || key !== sessionKey) {
      if (activeAccZone !== null) {
        activeAccZone.state = 'mitigated';
        activeAccZone.endIndex = i;
        archivedZones.push(activeAccZone);
        activeAccZone = null;
      }
      sessionKey = key;
      barsInSession = 1;
      isLeadingIncomplete = i === 0 && useDayKey && bars[0].olderBarsNotLoaded === true;
      accHigh = bar.high;
      accLow = bar.low;
      sweptLow = false;
      sweptHigh = false;
      firedBull = false;
      firedBear = false;
    } else {
      barsInSession += 1;
      seenMultiBarSession = true;
      if (barsInSession <= accN) {
        if (bar.high > accHigh) accHigh = bar.high;
        if (bar.low < accLow) accLow = bar.low;
      }
      if (barsInSession === accN && !isLeadingIncomplete && accHigh - accLow > ICT_EPSILON) {
        activeAccZone = {
          id: `po3-acc-${i}`,
          zoneType: 'PO3',
          direction: 1,
          startIndex: i,
          endIndex: i,
          top: accHigh,
          bottom: accLow,
          midline: (accHigh + accLow) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        };
      }
    }

    let bullSig = false;
    let bearSig = false;

    if (barsInSession > accN && !isLeadingIncomplete) {
      if (activeAccZone !== null) {
        activeAccZone.endIndex = i;
      }
      if (bar.low < accLow) sweptLow = true;
      if (bar.high > accHigh) sweptHigh = true;
      if (!firedBull && sweptLow && bar.close > accLow && bar.close > bar.open) {
        firedBull = true;
        bullSig = true;
      }
      if (!firedBear && sweptHigh && bar.close < accHigh && bar.close < bar.open) {
        firedBear = true;
        bearSig = true;
      }
    } else if (!seenMultiBarSession && barsInSession === 1 && i >= accN) {
      let winHigh = Number.NEGATIVE_INFINITY;
      let winLow = Number.POSITIVE_INFINITY;
      for (let j = i - accN; j < i; j += 1) {
        if (bars[j].high > winHigh) winHigh = bars[j].high;
        if (bars[j].low < winLow) winLow = bars[j].low;
      }
      const atrVal = atr[i];
      const range = winHigh - winLow;
      if (
        atrVal !== null
        && Number.isFinite(atrVal)
        && atrVal > 0
        && range > ICT_EPSILON
        && range <= 3.0 * atrVal
      ) {
        bullSig = bar.low < winLow && bar.close > winLow && bar.close > bar.open;
        bearSig = bar.high > winHigh && bar.close < winHigh && bar.close < bar.open;
        if (bullSig || bearSig) {
          archivedZones.push({
            id: `po3-day-${i}`,
            zoneType: 'PO3',
            direction: bullSig ? 1 : -1,
            startIndex: i,
            endIndex: i,
            top: winHigh,
            bottom: winLow,
            midline: (winHigh + winLow) * 0.5,
            state: 'mitigated',
            mitigatedIndex: i,
            invertedIndex: null,
          });
        }
      }
    }

    if (bullSig && !bearSig) {
      signal[i] = 1;
    } else if (bearSig && !bullSig) {
      signal[i] = -1;
    } else if (bullSig && bearSig) {
      signal[i] = bar.close >= bar.open ? 1 : -1;
    }
  }

  if (activeAccZone !== null) archivedZones.push(activeAccZone);

  return { signal, zones: sortZones(archivedZones) };
}

export const buildICT_POWER_OF_THREE: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_POWER_OF_THREE' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const series = computePo3Series(bars, indicator.accumBars);
  const zones: RenderableZone[] = series.zones.map((z) => {
    const base = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    return {
      id: z.id,
      startIndex: z.startIndex,
      endIndex: z.endIndex,
      top: z.top,
      bottom: z.bottom,
      fillColor: withAlpha(base, isActive ? 0.14 : 0.06),
      borderColor: withAlpha(base, isActive ? 0.55 : 0.25),
      label: 'PO3',
      state: z.state,
    };
  });
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.signal.length; i += 1) {
    if (series.signal[i] === 1) {
      markers.push({
        key: `po3-b-${i}`,
        index: i,
        label: 'PO3 B',
        position: 'below',
        color: bullColor,
        title: 'PO3 Bullish Distribution',
      });
    } else if (series.signal[i] === -1) {
      markers.push({
        key: `po3-s-${i}`,
        index: i,
        label: 'PO3 S',
        position: 'above',
        color: bearColor,
        title: 'PO3 Bearish Distribution',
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
