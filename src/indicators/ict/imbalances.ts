import type { ChartIndicator, OHLCBar } from '@/engine/types';
import {
  buildLineSeries,
  type IndicatorBuilder,
  type RenderableZone,
} from '../base';
import { getCompactIndicatorDisplayLabel } from '../catalog';
import { computeWilderAtr, pushActiveZone, updateZones } from './core';
import {
  ICT_DEFAULT_ATR_PERIOD,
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
  ceColor?: string,
): RenderableZone[] {
  return zones.map((z) => {
    const baseColor = z.direction === 1 ? bullColor : bearColor;
    const isActive = z.state === 'active';
    const mapped: RenderableZone = {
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
    if (ceColor !== undefined) {
      mapped.midlinePrice = z.midline;
      mapped.midlineColor = withAlpha(ceColor, isActive ? 0.85 : 0.35);
    }
    return mapped;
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

export interface ImbalanceSuiteSeries {
  fvgDir: Array<-1 | 0 | 1>;
  fvgRetest: Array<-1 | 0 | 1>;
  fvgCe: Array<number | null>;
  ifvgDir: Array<-1 | 0 | 1>;
  bprDir: Array<-1 | 0 | 1>;
  bprRetest: Array<-1 | 0 | 1>;
  fvgZones: IctZone[];
  ifvgZones: IctZone[];
  bprZones: IctZone[];
}

/**
 * Single-pass causal Fair Value Gap, Consequent Encroachment, Inversion FVG,
 * and Balanced Price Range evaluator.
 *
 * Every zone emits strictly on confirmation bar `i` (`startIndex = i`). Active
 * buffers stay capped at `ICT_MAX_ACTIVE_ZONES_PER_SIDE` per side while evicted
 * zones are archived with `state: 'active'` so prefix-stability checks never
 * observe retroactive removal or state mutation.
 */
export function computeImbalanceSuite(
  bars: readonly OHLCBar[],
  atrMult = 0.25,
  maxAgeBars = 50,
  mitigationMode: IctMitigationMode = 'close',
): ImbalanceSuiteSeries {
  const n = bars.length;
  const fvgDir: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const fvgRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const fvgCe: Array<number | null> = new Array(n).fill(null);
  const ifvgDir: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const bprDir: Array<-1 | 0 | 1> = new Array(n).fill(0);
  const bprRetest: Array<-1 | 0 | 1> = new Array(n).fill(0);

  if (n === 0) {
    return {
      fvgDir,
      fvgRetest,
      fvgCe,
      ifvgDir,
      bprDir,
      bprRetest,
      fvgZones: [],
      ifvgZones: [],
      bprZones: [],
    };
  }

  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const activeFvgs: IctZone[] = [];
  const archivedFvgs: IctZone[] = [];
  const unbrokenFvgs: IctZone[] = [];
  const activeIfvgs: IctZone[] = [];
  const archivedIfvgs: IctZone[] = [];
  const activeBprs: IctZone[] = [];
  const archivedBprs: IctZone[] = [];
  const ageLimit = Math.max(1, Math.floor(maxAgeBars));

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];

    // 1. Evaluate retests against active zones before bar-i updates or creation.
    fvgRetest[i] = detectZoneRetest(activeFvgs, bar);
    bprRetest[i] = detectZoneRetest(activeBprs, bar);

    // 2. Advance active zone lifecycles causally.
    const fvgClosed = updateZones(activeFvgs, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < fvgClosed.length; t += 1) archivedFvgs.push(fvgClosed[t]);
    const ifvgClosed = updateZones(activeIfvgs, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < ifvgClosed.length; t += 1) archivedIfvgs.push(ifvgClosed[t]);
    const bprClosed = updateZones(activeBprs, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < bprClosed.length; t += 1) archivedBprs.push(bprClosed[t]);

    // 3. Check unbroken FVGs for full close-through inversions (IFVG).
    let bullIfvg = false;
    let bearIfvg = false;
    let writeUnbroken = 0;
    for (let j = 0; j < unbrokenFvgs.length; j += 1) {
      const u = unbrokenFvgs[j];
      if (u.startIndex < i && u.direction === 1 && bar.close < u.bottom) {
        bearIfvg = true;
        const evicted = pushActiveZone(
          activeIfvgs,
          {
            id: `ifvg-bear-${i}-${u.startIndex}`,
            zoneType: 'IFVG',
            direction: -1,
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
        if (evicted) archivedIfvgs.push(evicted);
        continue;
      }
      if (u.startIndex < i && u.direction === -1 && bar.close > u.top) {
        bullIfvg = true;
        const evicted = pushActiveZone(
          activeIfvgs,
          {
            id: `ifvg-bull-${i}-${u.startIndex}`,
            zoneType: 'IFVG',
            direction: 1,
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
        if (evicted) archivedIfvgs.push(evicted);
        continue;
      }
      unbrokenFvgs[writeUnbroken] = u;
      writeUnbroken += 1;
    }
    unbrokenFvgs.length = writeUnbroken;

    if (bullIfvg && !bearIfvg) {
      ifvgDir[i] = 1;
    } else if (bearIfvg && !bullIfvg) {
      ifvgDir[i] = -1;
    } else if (bullIfvg && bearIfvg) {
      ifvgDir[i] = bar.close >= bar.open ? 1 : -1;
    }

    // 4. Detect newly confirmed 3-bar FVGs and overlapping BPRs.
    const atrVal = atr[i];
    if (i >= 2 && atrVal !== null && Number.isFinite(atrVal) && atrVal > 0) {
      const prev2 = bars[i - 2];
      const newFvgs: IctZone[] = [];

      const bullGap = bar.low - prev2.high;
      if (bullGap > ICT_EPSILON && bullGap >= atrMult * atrVal) {
        newFvgs.push({
          id: `fvg-bull-${i}`,
          zoneType: 'FVG',
          direction: 1,
          startIndex: i,
          endIndex: i,
          top: bar.low,
          bottom: prev2.high,
          midline: (bar.low + prev2.high) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        });
      }

      const bearGap = prev2.low - bar.high;
      if (bearGap > ICT_EPSILON && bearGap >= atrMult * atrVal) {
        newFvgs.push({
          id: `fvg-bear-${i}`,
          zoneType: 'FVG',
          direction: -1,
          startIndex: i,
          endIndex: i,
          top: prev2.low,
          bottom: bar.high,
          midline: (prev2.low + bar.high) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        });
      }

      for (let k = 0; k < newFvgs.length; k += 1) {
        const nf = newFvgs[k];
        fvgDir[i] = nf.direction;

        for (let j = 0; j < activeFvgs.length; j += 1) {
          const opp = activeFvgs[j];
          if (opp.direction !== -nf.direction) continue;
          if (i - opp.startIndex > ageLimit) continue;
          const ovTop = Math.min(nf.top, opp.top);
          const ovBot = Math.max(nf.bottom, opp.bottom);
          if (ovTop - ovBot > ICT_EPSILON) {
            const evictedBpr = pushActiveZone(
              activeBprs,
              {
                id: `bpr-${nf.direction > 0 ? 'bull' : 'bear'}-${i}-${opp.startIndex}`,
                zoneType: 'BPR',
                direction: nf.direction,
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
            if (evictedBpr) archivedBprs.push(evictedBpr);
            bprDir[i] = nf.direction;
          }
        }

        const evictedFvg = pushActiveZone(activeFvgs, nf, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
        if (evictedFvg) archivedFvgs.push(evictedFvg);
        pushActiveZone(unbrokenFvgs, { ...nf }, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
      }
    }

    // 5. Latest active FVG Consequent Encroachment midline.
    fvgCe[i] = activeFvgs.length > 0 ? activeFvgs[activeFvgs.length - 1].midline : null;
  }

  return {
    fvgDir,
    fvgRetest,
    fvgCe,
    ifvgDir,
    bprDir,
    bprRetest,
    fvgZones: sortZones(archivedFvgs.concat(activeFvgs)),
    ifvgZones: sortZones(archivedIfvgs.concat(activeIfvgs)),
    bprZones: sortZones(archivedBprs.concat(activeBprs)),
  };
}

export interface VolumeImbalanceSeries {
  volImb: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal Volume Imbalance detector: real-body gap between consecutive bars
 * where candle wicks still overlap.
 */
export function computeVolumeImbalanceSeries(
  bars: readonly OHLCBar[],
  mitigationMode: IctMitigationMode = 'close',
): VolumeImbalanceSeries {
  const n = bars.length;
  const volImb: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { volImb, zones: [] };

  const activeVis: IctZone[] = [];
  const archivedVis: IctZone[] = [];

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];
    const closed = updateZones(activeVis, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < closed.length; t += 1) archivedVis.push(closed[t]);

    if (i < 1) continue;
    const prev = bars[i - 1];
    const prevBodyTop = Math.max(prev.open, prev.close);
    const prevBodyBot = Math.min(prev.open, prev.close);
    const curBodyTop = Math.max(bar.open, bar.close);
    const curBodyBot = Math.min(bar.open, bar.close);

    if (curBodyBot - prevBodyTop > ICT_EPSILON && bar.low <= prev.high) {
      volImb[i] = 1;
      const evicted = pushActiveZone(
        activeVis,
        {
          id: `vi-bull-${i}`,
          zoneType: 'VI',
          direction: 1,
          startIndex: i,
          endIndex: i,
          top: curBodyBot,
          bottom: prevBodyTop,
          midline: (curBodyBot + prevBodyTop) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        },
        ICT_MAX_ACTIVE_ZONES_PER_SIDE,
      );
      if (evicted) archivedVis.push(evicted);
    } else if (prevBodyBot - curBodyTop > ICT_EPSILON && bar.high >= prev.low) {
      volImb[i] = -1;
      const evicted = pushActiveZone(
        activeVis,
        {
          id: `vi-bear-${i}`,
          zoneType: 'VI',
          direction: -1,
          startIndex: i,
          endIndex: i,
          top: prevBodyBot,
          bottom: curBodyTop,
          midline: (prevBodyBot + curBodyTop) * 0.5,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        },
        ICT_MAX_ACTIVE_ZONES_PER_SIDE,
      );
      if (evicted) archivedVis.push(evicted);
    }
  }

  return { volImb, zones: sortZones(archivedVis.concat(activeVis)) };
}

export interface LiquidityVoidSeries {
  liqVoid: Array<-1 | 0 | 1>;
  zones: IctZone[];
}

/**
 * Causal Liquidity Void detector: consecutive same-direction impulse bars
 * whose body meets or exceeds `atrMult * ATR(14)`. Emits strictly on bar `i`
 * when the streak reaches `minBars`.
 */
export function computeLiquidityVoidSeries(
  bars: readonly OHLCBar[],
  atrMult = 1.2,
  minBars = 3,
  mitigationMode: IctMitigationMode = 'close',
): LiquidityVoidSeries {
  const n = bars.length;
  const liqVoid: Array<-1 | 0 | 1> = new Array(n).fill(0);
  if (n === 0) return { liqVoid, zones: [] };

  const required = Math.max(1, Math.floor(minBars));
  const atr = computeWilderAtr(bars, ICT_DEFAULT_ATR_PERIOD);
  const activeVoids: IctZone[] = [];
  const archivedVoids: IctZone[] = [];

  let streakDir: -1 | 0 | 1 = 0;
  let streakLen = 0;
  let streakLow = 0;
  let streakHigh = 0;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];
    const closed = updateZones(activeVoids, bar, i, mitigationMode, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
    for (let t = 0; t < closed.length; t += 1) archivedVoids.push(closed[t]);

    const atrVal = atr[i];
    const body = bar.close - bar.open;
    const isImpulse =
      atrVal !== null
      && Number.isFinite(atrVal)
      && atrVal > 0
      && body !== 0
      && Number.isFinite(body)
      && Math.abs(body) >= atrMult * atrVal;

    if (!isImpulse) {
      streakDir = 0;
      streakLen = 0;
      continue;
    }

    const dir: -1 | 1 = body > 0 ? 1 : -1;
    if (dir === streakDir) {
      streakLen += 1;
      if (bar.low < streakLow) streakLow = bar.low;
      if (bar.high > streakHigh) streakHigh = bar.high;
    } else {
      streakDir = dir;
      streakLen = 1;
      streakLow = bar.low;
      streakHigh = bar.high;
    }

    if (streakLen >= required) {
      liqVoid[i] = streakDir;
      if (streakLen === required) {
        const evicted = pushActiveZone(
          activeVoids,
          {
            id: `void-${streakDir > 0 ? 'bull' : 'bear'}-${i}`,
            zoneType: 'VOID',
            direction: streakDir,
            startIndex: i,
            endIndex: i,
            top: streakHigh,
            bottom: streakLow,
            midline: (streakHigh + streakLow) * 0.5,
            state: 'active',
            mitigatedIndex: null,
            invertedIndex: null,
          },
          ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        if (evicted) archivedVoids.push(evicted);
      }
    }
  }

  return { liqVoid, zones: sortZones(archivedVoids.concat(activeVoids)) };
}

export const buildICT_FVG: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_FVG' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#26a69a';
  const bearColor = indicator.bearColor ?? '#ef5350';
  const ceColor = indicator.ceColor ?? '#f4d35e';
  const suite = computeImbalanceSuite(bars, indicator.atrMult, 50, indicator.mitigationMode ?? 'close');
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [
      buildLineSeries('fvgCe', 'FVG CE (50%)', suite.fvgCe, bars.length, ceColor, 1, 'dashed'),
    ],
    zones: toRenderableZones(suite.fvgZones, bullColor, bearColor, 'FVG', ceColor),
  };
};

export const buildICT_IFVG: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_IFVG' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#29b6f6';
  const bearColor = indicator.bearColor ?? '#ff7043';
  const suite = computeImbalanceSuite(bars, indicator.atrMult, 50, indicator.mitigationMode ?? 'close');
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(suite.ifvgZones, bullColor, bearColor, 'IFVG'),
  };
};

export const buildICT_BPR: IndicatorBuilder<Extract<ChartIndicator, { kind: 'ICT_BPR' }>> = (
  bars,
  indicator,
) => {
  const bullColor = indicator.bullColor ?? '#66bb6a';
  const bearColor = indicator.bearColor ?? '#ec407a';
  const suite = computeImbalanceSuite(
    bars,
    indicator.atrMult,
    indicator.maxAgeBars ?? 50,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(suite.bprZones, bullColor, bearColor, 'BPR'),
  };
};

export const buildICT_VOLUME_IMBALANCE: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_VOLUME_IMBALANCE' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#4dd0e1';
  const bearColor = indicator.bearColor ?? '#ffb74d';
  const series = computeVolumeImbalanceSeries(bars, indicator.mitigationMode ?? 'close');
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(series.zones, bullColor, bearColor, 'VI'),
  };
};

export const buildICT_LIQUIDITY_VOID: IndicatorBuilder<
  Extract<ChartIndicator, { kind: 'ICT_LIQUIDITY_VOID' }>
> = (bars, indicator) => {
  const bullColor = indicator.bullColor ?? '#7e57c2';
  const bearColor = indicator.bearColor ?? '#ab47bc';
  const series = computeLiquidityVoidSeries(
    bars,
    indicator.atrMult,
    indicator.minBars,
    indicator.mitigationMode ?? 'close',
  );
  return {
    indicator,
    title: getCompactIndicatorDisplayLabel(indicator),
    lines: [],
    zones: toRenderableZones(series.zones, bullColor, bearColor, 'VOID'),
  };
};
