import type { ChartIndicator, OHLCBar } from '@/engine/types';
import type { IndicatorBuilder, RenderableZone } from '../base';
import { getCompactIndicatorDisplayLabel } from '../catalog';
import {
  computeWilderAtr,
  detectSwings,
  displacementDirections,
  pushActiveZone,
  updateZones,
} from './core';
import { computeLiquiditySeries } from './liquidity';
import { computeMarketStructureSeries } from './market-structure';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_EPSILON,
  ICT_MAX_ACTIVE_ZONES_PER_SIDE,
  type IctMitigationMode,
  type IctZone,
} from './types';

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

function toRenderableZones(
  zones: readonly IctZone[],
  bullColor: string,
  bearColor: string,
  label: string,
): RenderableZone[] {
  return zones.map((z) => {
    const baseColor = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    return {
      id: z.id,
      startIndex: z.startIndex,
      endIndex: z.endIndex,
      top: z.top,
      bottom: z.bottom,
      fillColor: withAlpha(baseColor, isActive ? 0.18 : 0.08),
      borderColor: withAlpha(baseColor, isActive ? 0.65 : 0.28),
      label,
      state: z.state,
    };
  });
}

function detectZoneRetest(activeZones: readonly IctZone[], bar: OHLCBar): -1 | 0 | 1 {
  for (let idx = activeZones.length - 1; idx >= 0; idx -= 1) {
    const z = activeZones[idx];
    if (z.direction === 1) {
      if (bar.low <= z.top && bar.close >= z.bottom) return 1;
    } else if (bar.high >= z.bottom && bar.close <= z.top) {
      return -1;
    }
  }
  return 0;
}

export interface BlockSuiteSeries {
  obRetest: Array<-1 | 0 | 1>;
  breakerRetest: Array<-1 | 0 | 1>;
  mitigationRetest: Array<-1 | 0 | 1>;
  obZones: IctZone[];
  breakerZones: IctZone[];
  mitigationZones: IctZone[];
}

/**
 * Single-pass causal Order Block, Breaker Block, and Mitigation Block evaluator.
 *
 * - Order Blocks emit strictly on the displacement BOS/CHoCH confirmation bar `i`,
 *   referencing the most recent opposing candle within the prior 20 bars.
 * - Failed Order Blocks closed past their opposite boundary with displacement flip
 *   into a Breaker Block if a liquidity sweep occurred since OB creation, otherwise
 *   into a Mitigation Block.
 * - Evicted zones stay archived with `state: 'active'` for prefix stability.
 */
export function computeBlockSuite(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  atrMult = ICT_DEFAULT_BODY_ATR_MULT,
  mitigationMode: IctMitigationMode = 'close',
): BlockSuiteSeries {
  const n = bars.length;
  const obRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const breakerRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const mitigationRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);

  if (n === 0) {
    return {
      obRetest,
      breakerRetest,
      mitigationRetest,
      obZones: [],
      breakerZones: [],
      mitigationZones: [],
    };
  }

  const ms = computeMarketStructureSeries(bars, leftLen, rightLen, atrMult);
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const disp = displacementDirections(bars, atr, atrMult, ICT_DEFAULT_MIN_BODY_RATIO);
  const liq = computeLiquiditySeries(bars, leftLen, rightLen, 0.25, atrMult);

  const activeObs: IctZone[] = [];
  const archivedObs: IctZone[] = [];
  const unbrokenObs: IctZone[] = [];
  const activeBreakers: IctZone[] = [];
  const archivedBreakers: IctZone[] = [];
  const activeMitigations: IctZone[] = [];
  const archivedMitigations: IctZone[] = [];

  let lastBslSweepBar = -1;
  let lastSslSweepBar = -1;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Update causal liquidity sweep trackers.
    if (liq.sweep[i] === -1) lastBslSweepBar = i;
    if (liq.sweep[i] === 1) lastSslSweepBar = i;

    // 2. Evaluate retests against active zones before bar-i updates or creation.
    obRetest[i] = detectZoneRetest(activeObs, bar);
    breakerRetest[i] = detectZoneRetest(activeBreakers, bar);
    mitigationRetest[i] = detectZoneRetest(activeMitigations, bar);

    // 3. Advance active zone lifecycles causally.
    const obClosed = updateZones(activeObs, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < obClosed.length; t += 1) archivedObs.push(obClosed[t]);
    const bbClosed = updateZones(activeBreakers, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < bbClosed.length; t += 1) archivedBreakers.push(bbClosed[t]);
    const mbClosed = updateZones(activeMitigations, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < mbClosed.length; t += 1) archivedMitigations.push(mbClosed[t]);

    // 4. Check unbroken OBs for failure into Breaker (with sweep) or Mitigation (no sweep).
    let writeUnbroken = 0;
    for (let j = 0; j < unbrokenObs.length; j += 1) {
      const u = unbrokenObs[j];
      const bullObFailed = u.startIndex < i && u.direction === 1 && bar.close < u.bottom;
      const bearObFailed = u.startIndex < i && u.direction === -1 && bar.close > u.top;
      if (bullObFailed || bearObFailed) {
        const flippedDir: -1 | 1 = bullObFailed ? -1 : 1;
        if (disp[i] === flippedDir) {
          const hadPriorSweep =
            (flippedDir === -1 && lastBslSweepBar >= u.startIndex)
            || (flippedDir === 1 && lastSslSweepBar >= u.startIndex);
          if (hadPriorSweep) {
            const evicted = pushActiveZone(
              activeBreakers,
              {
                id: `bb-${flippedDir > 0 ? 'bull' : 'bear'}-${i}-${u.startIndex}`,
                zoneType: 'BB',
                direction: flippedDir,
                startIndex: i,
                endIndex: i,
                top: u.top,
                bottom: u.bottom,
                midline: u.midline,
                state: 'active',
                mitigatedIndex: null,
                invertedIndex: null,
              },
              ICT_MAX_ACTIVE_ZONES_PER_SIDE,
            );
            if (evicted) archivedBreakers.push(evicted);
          } else {
            const evicted = pushActiveZone(
              activeMitigations,
              {
                id: `mb-${flippedDir > 0 ? 'bull' : 'bear'}-${i}-${u.startIndex}`,
                zoneType: 'MB',
                direction: flippedDir,
                startIndex: i,
                endIndex: i,
                top: u.top,
                bottom: u.bottom,
                midline: u.midline,
                state: 'active',
                mitigatedIndex: null,
                invertedIndex: null,
              },
              ICT_MAX_ACTIVE_ZONES_PER_SIDE,
            );
            if (evicted) archivedMitigations.push(evicted);
          }
        }
        continue;
      }
      unbrokenObs[writeUnbroken] = u;
      writeUnbroken += 1;
    }
    unbrokenObs.length = writeUnbroken;

    // 5. Emit a new Order Block strictly on displacement BOS/CHoCH confirmation bar i.
    const breakDir: -1 | 0 | 1 = ms.bos[i] !== 0 ? ms.bos[i] : ms.choch[i];
    const hasDisp = breakDir !== 0 && (disp[i] === breakDir || (i > 0 && disp[i - 1] === breakDir));
    if (hasDisp) {
      const scanStart = Math.max(0, i - 20);
      let foundIdx = -1;
      for (let k = i - 1; k >= scanStart; k -= 1) {
        const isOpposing = breakDir === 1 ? bars[k].close < bars[k].open : bars[k].close > bars[k].open;
        if (isOpposing) {
          foundIdx = k;
          break;
        }
      }
      if (foundIdx >= 0) {
        const obBar = bars[foundIdx];
        const newOb: IctZone = {
          id: `ob-${breakDir > 0 ? 'bull' : 'bear'}-${i}`,
          zoneType: 'OB',
          direction: breakDir as -1 | 1,
          startIndex: i,
          endIndex: i,
          top: obBar.high,
          bottom: obBar.low,
          midline: (obBar.high + obBar.low) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        };
        const evicted = pushActiveZone(activeObs, newOb, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
        if (evicted) archivedObs.push(evicted);
        pushActiveZone(unbrokenObs, { ...newOb }, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
      }
    }
  }

  return {
    obRetest,
    breakerRetest,
    mitigationRetest,
    obZones: sortZones(archivedObs.concat(activeObs)),
    breakerZones: sortZones(archivedBreakers.concat(activeBreakers)),
    mitigationZones: sortZones(archivedMitigations.concat(activeMitigations)),
  };
}

export interface RejectionBlockSeries {
  rejectionRetest: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal Rejection Block detector: emits body-edge to wick-tip zones strictly
 * on `confirmIndex = i` when a confirmed swing candle's extreme wick satisfies
 * `wick >= wickRatio * body`.
 */
export function computeRejectionBlockSeries(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
  wickRatio = 1.5,
  mitigationMode: IctMitigationMode = 'close',
): RejectionBlockSeries {
  const n = bars.length;
  const rejectionRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { rejectionRetest, zones: [] };

  const pivots = detectSwings(bars, leftLen, rightLen);
  let pivotCursor = 0;
  const activeRbs: IctZone[] = [];
  const archivedRbs: IctZone[] = [];

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Check retests before updating or creating zones on bar i.
    rejectionRetest[i] = detectZoneRetest(activeRbs, bar);

    // 2. Advance active zones.
    const closed = updateZones(activeRbs, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < closed.length; t += 1) archivedRbs.push(closed[t]);

    // 3. Absorb pivots confirmed on bar i.
    while (pivotCursor < pivots.length && pivots[pivotCursor].confirmIndex === i) {
      const p = pivots[pivotCursor];
      pivotCursor += 1;
      const pb = bars[p.pivotIndex];
      const bodyTop = Math.max(pb.open, pb.close);
      const bodyBot = Math.min(pb.open, pb.close);
      const body = bodyTop - bodyBot;

      if (p.kind === 'high') {
        const upperWick = pb.high - bodyTop;
        if (upperWick > ICT_EPSILON && upperWick >= wickRatio * body) {
          const evicted = pushActiveZone(
            activeRbs,
            {
              id: `rb-bear-${i}-${p.pivotIndex}`,
              zoneType: 'RB',
              direction: -1,
              startIndex: i,
              endIndex: i,
              top: pb.high,
              bottom: bodyTop,
              midline: (pb.high + bodyTop) * 0.5,
              state: 'active',
              mitigatedIndex: null,
              invertedIndex: null,
            },
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
          );
          if (evicted) archivedRbs.push(evicted);
        }
      } else {
        const lowerWick = bodyBot - pb.low;
        if (lowerWick > ICT_EPSILON && lowerWick >= wickRatio * body) {
          const evicted = pushActiveZone(
            activeRbs,
            {
              id: `rb-bull-${i}-${p.pivotIndex}`,
              zoneType: 'RB',
              direction: 1,
              startIndex: i,
              endIndex: i,
              top: bodyBot,
              bottom: pb.low,
              midline: (bodyBot + pb.low) * 0.5,
              state: 'active',
              mitigatedIndex: null,
              invertedIndex: null,
            },
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
          );
          if (evicted) archivedRbs.push(evicted);
        }
      }
    }
  }

  return { rejectionRetest, zones: sortZones(archivedRbs.concat(activeRbs)) };
}

export const buildICT_ORDER_BLOCK: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_ORDER_BLOCK' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const suite = computeBlockSuite(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrMult,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(suite.obZones, bullColor, bearColor, 'OB'),
  };
};

export const buildICT_BREAKER_BLOCK: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_BREAKER_BLOCK' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#29b6f6';
  const bearColor = indicator.bearColor ?? '#ff7043';
  const suite = computeBlockSuite(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrMult,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(suite.breakerZones, bullColor, bearColor, 'BB'),
  };
};

export const buildICT_MITIGATION_BLOCK: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_MITIGATION_BLOCK' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#9ccc65';
  const bearColor = indicator.bearColor ?? '#ffa726';
  const suite = computeBlockSuite(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.atrMult,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(suite.mitigationZones, bullColor, bearColor, 'MB'),
  };
};

export const buildICT_REJECTION_BLOCK: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_REJECTION_BLOCK' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#00acc1';
  const bearColor = indicator.bearColor ?? '#e91e63';
  const series = computeRejectionBlockSeries(
    bars,
    indicator.leftLen,
    indicator.rightLen,
    indicator.wickRatio,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(series.zones, bullColor, bearColor, 'RB'),
  };
};
