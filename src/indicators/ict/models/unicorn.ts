import type { ChartIndicator, OHLCBar } from '@/engine/types';
import type {
  IndicatorBuilder,
  RenderableMarker,
  RenderableZone,
} from '../../base';
import { getCompactIndicatorDisplayLabel } from '../../catalog';
import { computeBlockSuite } from '../blocks';
import { pushActiveZone, updateZones } from '../core';
import { computeImbalanceSuite } from '../imbalances';
import {
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_EPSILON,
  ICT_MAX_ACTIVE_ZONES_PER_SIDE,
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

export interface UnicornSeries {
  signal: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal ICT Unicorn Model: geometric overlap between an active Breaker Block
 * and an active same-direction Fair Value Gap (within 20 bars), replayed
 * strictly by `startIndex` so final archived state never leaks backward.
 */
export function computeUnicornSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  atrMult = ICT_DEFAULT_BODY_ATR_MULT,
): UnicornSeries {
  const n = bars.length;
  const signal: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { signal, zones: [] };

  const blocks = computeBlockSuite(bars, leftLen, rightLen, atrMult, 'close');
  const imb = computeImbalanceSuite(bars, 0.25, 50, 'close');

  const bbZones = blocks.breakerZones;
  const fvgZones = imb.fvgZones;
  let bbCursor = 0;
  let fvgCursor = 0;

  const activeBB: IctZone[] = [];
  const activeFvg: IctZone[] = [];
  const activeUni: IctZone[] = [];
  const archivedUni: IctZone[] = [];

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. First-mitigation entry check against active Unicorn overlaps (newest-first).
    for (let idx = activeUni.length - 1; idx >= 0; idx -= 1) {
      const u = activeUni[idx];
      const hit = u.direction === 1
        ? bar.low <= u.top && bar.close >= u.bottom
        : bar.high >= u.bottom && bar.close <= u.top;
      if (hit) {
        signal[i] = u.direction;
        u.state = 'mitigated';
        u.endIndex = i;
        u.mitigatedIndex = i;
        archivedUni.push(u);
        activeUni.splice(idx, 1);
        break;
      }
    }

    // 2. Advance active Breaker, FVG, and remaining Unicorn zones causally.
    updateZones(activeBB, bar, i, 'close', ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    updateZones(activeFvg, bar, i, 'close', ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    const uniClosed = updateZones(activeUni, bar, i, 'close', ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < uniClosed.length; t += 1) archivedUni.push(uniClosed[t]);

    // 3. Absorb Breaker Blocks confirmed on bar i and intersect with active FVGs.
    while (bbCursor < bbZones.length && bbZones[bbCursor].startIndex === i) {
      const src = bbZones[bbCursor];
      bbCursor += 1;
      const bb: IctZone = {
        ...src,
        state: 'active',
        endIndex: i,
        mitigatedIndex: null,
        invertedIndex: null,
      };
      for (let j = 0; j < activeFvg.length; j += 1) {
        const f = activeFvg[j];
        if (f.direction !== bb.direction || i - f.startIndex > 20) continue;
        const ovTop = Math.min(bb.top, f.top);
        const ovBot = Math.max(bb.bottom, f.bottom);
        if (ovTop - ovBot > ICT_EPSILON) {
          const dirLabel = bb.direction > 0 ? 'bull' : 'bear';
          const evicted = pushActiveZone(
            activeUni,
            {
              id: `uni-${dirLabel}-${i}-b${bb.startIndex}-f${f.startIndex}`,
              zoneType: 'UNI',
              direction: bb.direction,
              startIndex: i,
              endIndex: i,
              top: ovTop,
              bottom: ovBot,
              midline: (ovTop + ovBot) * 0.5,
              state: 'active',
              mitigatedIndex: null,
              invertedIndex: null,
            },
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
          );
          if (evicted) archivedUni.push(evicted);
        }
      }
      pushActiveZone(activeBB, bb, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    }

    // 4. Absorb FVGs confirmed on bar i and intersect with active Breaker Blocks.
    while (fvgCursor < fvgZones.length && fvgZones[fvgCursor].startIndex === i) {
      const src = fvgZones[fvgCursor];
      fvgCursor += 1;
      const f: IctZone = {
        ...src,
        state: 'active',
        endIndex: i,
        mitigatedIndex: null,
        invertedIndex: null,
      };
      for (let j = 0; j < activeBB.length; j += 1) {
        const bb = activeBB[j];
        if (bb.direction !== f.direction || i - bb.startIndex > 20) continue;
        const ovTop = Math.min(bb.top, f.top);
        const ovBot = Math.max(bb.bottom, f.bottom);
        if (ovTop - ovBot > ICT_EPSILON) {
          const dirLabel = f.direction > 0 ? 'bull' : 'bear';
          const evicted = pushActiveZone(
            activeUni,
            {
              id: `uni-${dirLabel}-${i}-f${f.startIndex}-b${bb.startIndex}`,
              zoneType: 'UNI',
              direction: f.direction,
              startIndex: i,
              endIndex: i,
              top: ovTop,
              bottom: ovBot,
              midline: (ovTop + ovBot) * 0.5,
              state: 'active',
              mitigatedIndex: null,
              invertedIndex: null,
            },
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
          );
          if (evicted) archivedUni.push(evicted);
        }
      }
      pushActiveZone(activeFvg, f, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    }
  }

  return { signal, zones: sortZones(archivedUni.concat(activeUni)) };
}

export const buildICT_UNICORN: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_UNICORN' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#ab47bc';
  const bearColor = indicator.bearColor ?? '#ec407a';
  const series = computeUnicornSeries(bars, indicator.leftLen, indicator.rightLen, indicator.atrMult);
  const zones: RenderableZone[] = series.zones.map((z) => {
    const base = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    return {
      id: z.id,
      startIndex: z.startIndex,
      endIndex: z.endIndex,
      top: z.top,
      bottom: z.bottom,
      fillColor: withAlpha(base, isActive ? 0.22 : 0.08),
      borderColor: withAlpha(base, isActive ? 0.72 : 0.3),
      label: 'UNI',
      state: z.state,
    };
  });
  const markers: RenderableMarker[] = [];
  for (let i = 0; i < series.signal.length; i += 1) {
    if (series.signal[i] === 1) {
      markers.push({
        key: `uni-b-${i}`,
        index: i,
        label: 'UNI B',
        position: 'below',
        color: bullColor,
        title: 'ICT Unicorn Bullish Mitigation',
      });
    } else if (series.signal[i] === -1) {
      markers.push({
        key: `uni-s-${i}`,
        index: i,
        label: 'UNI S',
        position: 'above',
        color: bearColor,
        title: 'ICT Unicorn Bearish Mitigation',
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
