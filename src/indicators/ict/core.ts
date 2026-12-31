import type { OHLCBar } from '@/engine/types';
import { tradingDayRuns } from '../base';
import {
  ICT_DEFAULT_ATR_PERIOD,
  ICT_DEFAULT_BODY_ATR_MULT,
  ICT_DEFAULT_LEFT_LEN,
  ICT_DEFAULT_MIN_BODY_RATIO,
  ICT_DEFAULT_RIGHT_LEN,
  ICT_EPSILON,
  ICT_MAX_ACTIVE_ZONES_PER_SIDE,
  type ConfirmedPivot,
  type DisplacementBar,
  type IctMitigationMode,
  type IctZone,
  type SessionLevel,
} from './types';

/**
 * Canonical causal swing pivot detector.
 *
 * A candidate pivot at `p = confirmIndex - rightLen` becomes known strictly on
 * `confirmIndex`. Left neighbors must be strictly less (for highs) or strictly
 * greater (for lows), while right neighbors allow equality, so equal peaks/troughs
 * resolve deterministically to the earliest occurrence in the window and flat
 * ranges emit zero pivots.
 */
export function detectSwings(
  bars: readonly OHLCBar[],
  leftLen = ICT_DEFAULT_LEFT_LEN,
  rightLen = ICT_DEFAULT_RIGHT_LEN,
): ConfirmedPivot[] {
  if (
    !Number.isInteger(leftLen)
    || !Number.isInteger(rightLen)
    || leftLen < 1
    || rightLen < 1
    || bars.length <= leftLen + rightLen
  ) {
    return [];
  }

  const pivots: ConfirmedPivot[] = [];
  for (let confirmIndex = leftLen + rightLen; confirmIndex < bars.length; confirmIndex += 1) {
    const p = confirmIndex - rightLen;
    const pivotHigh = bars[p].high;
    const pivotLow = bars[p].low;

    let isHigh = Number.isFinite(pivotHigh);
    let isLow = Number.isFinite(pivotLow);

    if (isHigh || isLow) {
      for (let j = p - leftLen; j < p; j += 1) {
        if (isHigh && !(Number.isFinite(bars[j].high) && pivotHigh > bars[j].high)) {
          isHigh = false;
        }
        if (isLow && !(Number.isFinite(bars[j].low) && pivotLow < bars[j].low)) {
          isLow = false;
        }
        if (!isHigh && !isLow) break;
      }
    }

    if (isHigh || isLow) {
      for (let j = p + 1; j <= confirmIndex; j += 1) {
        if (isHigh && !(Number.isFinite(bars[j].high) && pivotHigh >= bars[j].high)) {
          isHigh = false;
        }
        if (isLow && !(Number.isFinite(bars[j].low) && pivotLow <= bars[j].low)) {
          isLow = false;
        }
        if (!isHigh && !isLow) break;
      }
    }

    if (isHigh) {
      pivots.push({
        kind: 'high',
        pivotIndex: p,
        confirmIndex,
        price: pivotHigh,
      });
    }
    if (isLow) {
      pivots.push({
        kind: 'low',
        pivotIndex: p,
        confirmIndex,
        price: pivotLow,
      });
    }
  }
  return pivots;
}

/**
 * Wilder WEMA ATR matching `src/indicators/standard/volatility/atr.ts` and
 * `src-tauri-shell/src/native_scanner/ast/backtester_ext.rs::wilder_atr`.
 *
 * Skips bar 0, seeds with the SMA of the first `period` true ranges, and emits
 * its first output at bar index `period`.
 */
export function computeWilderAtr(
  bars: readonly OHLCBar[],
  period = ICT_DEFAULT_ATR_PERIOD,
): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (!Number.isInteger(period) || period <= 0 || bars.length <= period) {
    return out;
  }

  const exponent = 1 / period;
  let seedCount = 0;
  let seedSum = 0;
  let current: number | null = null;

  for (let i = 1; i < bars.length; i += 1) {
    const prevClose = bars[i - 1].close;
    const high = bars[i].high;
    const low = bars[i].low;
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));

    if (current !== null) {
      current = (tr - current) * exponent + current;
      out[i] = current;
    } else {
      seedSum += tr;
      seedCount += 1;
      if (seedCount === period) {
        current = seedSum / period;
        out[i] = current;
      }
    }
  }
  return out;
}

/**
 * Closed-bar displacement detection requiring a directional body exceeding both
 * `bodyAtrMult * atr[i]` and `minBodyRatio * max(high - low, 1e-9)`.
 */
export function detectDisplacement(
  bars: readonly OHLCBar[],
  atr: ReadonlyArray<number | null>,
  bodyAtrMult = ICT_DEFAULT_BODY_ATR_MULT,
  minBodyRatio = ICT_DEFAULT_MIN_BODY_RATIO,
): DisplacementBar[] {
  const out: DisplacementBar[] = [];
  const limit = Math.min(bars.length, atr.length);
  for (let i = 0; i < limit; i += 1) {
    const atrVal = atr[i];
    if (atrVal === null || !Number.isFinite(atrVal) || atrVal <= 0) continue;

    const bar = bars[i];
    const signedBody = bar.close - bar.open;
    if (signedBody === 0 || !Number.isFinite(signedBody)) continue;

    const bodySize = Math.abs(signedBody);
    const rangeSize = Math.max(bar.high - bar.low, ICT_EPSILON);
    const bodyRatio = bodySize / rangeSize;
    if (bodySize >= bodyAtrMult * atrVal && bodyRatio >= minBodyRatio) {
      out.push({
        index: i,
        direction: signedBody > 0 ? 1 : -1,
        bodySize,
        rangeSize,
        bodyRatio,
        atr: atrVal,
      });
    }
  }
  return out;
}

/** Dense per-bar displacement direction series (`+1`, `-1`, or `0`). */
export function displacementDirections(
  bars: readonly OHLCBar[],
  atr: ReadonlyArray<number | null>,
  bodyAtrMult = ICT_DEFAULT_BODY_ATR_MULT,
  minBodyRatio = ICT_DEFAULT_MIN_BODY_RATIO,
): Array<-1 | 0 | 1> {
  const out: Array<-1 | 0 | 1> = new Array(bars.length).fill(0);
  for (const item of detectDisplacement(bars, atr, bodyAtrMult, minBodyRatio)) {
    out[item.index] = item.direction;
  }
  return out;
}

function parseDateKey(dateText: string): number {
  const digits = dateText.slice(0, 10).replaceAll('-', '');
  if (/^\d{8}$/.test(digits)) return Number(digits);
  return 0;
}

/**
 * Extracts causal session/day boundaries and prior completed session levels.
 *
 * Uses `tradingDayRuns(bars)` on intraday bars carrying `dayKey`, falling back to
 * consecutive packed `YYYYMMDD` date runs for daily bars. Incomplete leading days
 * (`olderBarsNotLoaded: true`) never populate `prevDay*` levels.
 */
export function extractSessionLevels(bars: readonly OHLCBar[]): SessionLevel[] {
  if (bars.length === 0) return [];

  const intradayRuns = tradingDayRuns(bars);
  const runs = intradayRuns ?? (() => {
    const grouped: Array<{
      dayKey: number;
      start: number;
      end: number;
      high: number;
      low: number;
      close: number;
      complete: boolean;
    }> = [];
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i];
      const key = parseDateKey(bar.date);
      const last = grouped[grouped.length - 1];
      if (!last || last.dayKey !== key) {
        grouped.push({
          dayKey: key,
          start: i,
          end: i + 1,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          complete: true,
        });
      } else {
        last.end = i + 1;
        if (bar.high > last.high) last.high = bar.high;
        if (bar.low < last.low) last.low = bar.low;
        last.close = bar.close;
      }
    }
    return grouped;
  })();

  const levels: SessionLevel[] = [];
  let prevComplete: { high: number; low: number; close: number } | null = null;
  for (const run of runs) {
    levels.push({
      key: run.dayKey,
      startIndex: run.start,
      endIndex: run.end - 1,
      high: run.high,
      low: run.low,
      close: run.close,
      complete: run.complete,
      prevDayHigh: prevComplete ? prevComplete.high : null,
      prevDayLow: prevComplete ? prevComplete.low : null,
      prevDayClose: prevComplete ? prevComplete.close : null,
    });
    if (run.complete) {
      prevComplete = { high: run.high, low: run.low, close: run.close };
    }
  }
  return levels;
}

/** Projects causal prior-completed-session high/low/close onto every bar index. */
export function priorDayLevelsPerBar(bars: readonly OHLCBar[]): {
  high: Array<number | null>;
  low: Array<number | null>;
  close: Array<number | null>;
} {
  const high: Array<number | null> = new Array(bars.length).fill(null);
  const low: Array<number | null> = new Array(bars.length).fill(null);
  const close: Array<number | null> = new Array(bars.length).fill(null);
  for (const session of extractSessionLevels(bars)) {
    for (let i = session.startIndex; i <= session.endIndex; i += 1) {
      high[i] = session.prevDayHigh;
      low[i] = session.prevDayLow;
      close[i] = session.prevDayClose;
    }
  }
  return { high, low, close };
}

function clampZoneCap(maxActivePerSide: number): number {
  if (!Number.isFinite(maxActivePerSide)) return ICT_MAX_ACTIVE_ZONES_PER_SIDE;
  return Math.max(1, Math.min(ICT_MAX_ACTIVE_ZONES_PER_SIDE, Math.floor(maxActivePerSide)));
}

function enforceActiveZoneCap(
  activeZones: IctZone[],
  zoneType: string,
  direction: IctZone['direction'],
  cap: number,
): IctZone[] {
  const evicted: IctZone[] = [];
  let count = 0;
  for (let i = 0; i < activeZones.length; i += 1) {
    if (activeZones[i].zoneType === zoneType && activeZones[i].direction === direction) {
      count += 1;
    }
  }
  if (count <= cap) return evicted;

  let toRemove = count - cap;
  let writeIdx = 0;
  for (let i = 0; i < activeZones.length; i += 1) {
    const z = activeZones[i];
    if (toRemove > 0 && z.zoneType === zoneType && z.direction === direction) {
      evicted.push(z);
      toRemove -= 1;
    } else {
      activeZones[writeIdx] = z;
      writeIdx += 1;
    }
  }
  activeZones.length = writeIdx;
  return evicted;
}

/**
 * Appends a newly confirmed active zone into the bounded FIFO buffer for its
 * `(zoneType, direction)` bucket. Returns the evicted oldest active zone, if any.
 */
export function pushActiveZone(
  activeZones: IctZone[],
  zone: IctZone,
  maxActivePerSide = ICT_MAX_ACTIVE_ZONES_PER_SIDE,
): IctZone | null {
  const cap = clampZoneCap(maxActivePerSide);
  const activeCopy: IctZone = { ...zone, state: 'active' };
  activeZones.push(activeCopy);
  const evicted = enforceActiveZoneCap(activeZones, activeCopy.zoneType, activeCopy.direction, cap);
  return evicted[0] ?? null;
}

/**
 * Advances active zones causally against closed `bar` at `barIndex`.
 *
 * - A close past the opposite boundary inverts the zone (`state: 'inverted'`).
 * - Otherwise, `'close'` mode mitigates on a close at/through `midline`, and
 *   `'wick'` mode mitigates on a wick touching the near boundary.
 * - Transitioned zones freeze `endIndex = barIndex`, are removed from
 *   `activeZones`, and are returned to the caller.
 */
export function updateZones(
  activeZones: IctZone[],
  bar: OHLCBar,
  barIndex: number,
  mitigationMode: IctMitigationMode = 'close',
  maxActivePerSide = ICT_MAX_ACTIVE_ZONES_PER_SIDE,
): IctZone[] {
  const cap = clampZoneCap(maxActivePerSide);
  const transitioned: IctZone[] = [];
  let writeIdx = 0;

  for (let i = 0; i < activeZones.length; i += 1) {
    const zone = activeZones[i];
    if (zone.startIndex >= barIndex) {
      activeZones[writeIdx] = zone;
      writeIdx += 1;
      continue;
    }

    if (zone.direction === 1) {
      if (bar.close < zone.bottom) {
        zone.state = 'inverted';
        zone.endIndex = barIndex;
        zone.invertedIndex = barIndex;
        transitioned.push(zone);
        continue;
      }
      const mitigated = mitigationMode === 'close' ? bar.close <= zone.midline : bar.low <= zone.top;
      if (mitigated) {
        zone.state = 'mitigated';
        zone.endIndex = barIndex;
        zone.mitigatedIndex = barIndex;
        transitioned.push(zone);
        continue;
      }
    } else {
      if (bar.close > zone.top) {
        zone.state = 'inverted';
        zone.endIndex = barIndex;
        zone.invertedIndex = barIndex;
        transitioned.push(zone);
        continue;
      }
      const mitigated = mitigationMode === 'close' ? bar.close >= zone.midline : bar.high >= zone.bottom;
      if (mitigated) {
        zone.state = 'mitigated';
        zone.endIndex = barIndex;
        zone.mitigatedIndex = barIndex;
        transitioned.push(zone);
        continue;
      }
    }

    zone.endIndex = barIndex;
    activeZones[writeIdx] = zone;
    writeIdx += 1;
  }
  activeZones.length = writeIdx;

  // Defensively enforce the per-(zoneType, direction) hard cap if callers mutated activeZones directly.
  const seenBuckets = new Set<string>();
  for (let i = 0; i < activeZones.length; i += 1) {
    const z = activeZones[i];
    const key = `${z.zoneType}\0${z.direction}`;
    if (seenBuckets.has(key)) continue;
    seenBuckets.add(key);
    enforceActiveZoneCap(activeZones, z.zoneType, z.direction, cap);
  }

  return transitioned;
}

/**
 * Deterministic single-pass FVG lifecycle helper used by the ICT-0B shared
 * TS/Rust parity fixture to lock `pushActiveZone` and `updateZones`.
 * Zones emit strictly on confirmation bar `i` (the third bar of the 3-bar gap).
 */
export function simulateFvgZoneLifecycle(
  bars: readonly OHLCBar[],
  atr: ReadonlyArray<number | null>,
  minAtrMult = 0.25,
  mitigationMode: IctMitigationMode = 'close',
  maxActivePerSide = ICT_MAX_ACTIVE_ZONES_PER_SIDE,
): IctZone[] {
  const active: IctZone[] = [];
  const archived: IctZone[] = [];
  const limit = Math.min(bars.length, atr.length);

  for (let i = 0; i < limit; i += 1) {
    const transitioned = updateZones(active, bars[i], i, mitigationMode, maxActivePerSide);
    for (let t = 0; t < transitioned.length; t += 1) {
      archived.push(transitioned[t]);
    }
    if (i < 2) continue;
    const atrVal = atr[i];
    if (atrVal === null || !Number.isFinite(atrVal) || atrVal <= 0) continue;

    const prevHigh = bars[i - 2].high;
    const prevLow = bars[i - 2].low;
    const bar = bars[i];

    if (bar.low > prevHigh && bar.low - prevHigh >= minAtrMult * atrVal) {
      const evicted = pushActiveZone(
        active,
        {
          id: `fvg-bull-${i}`,
          zoneType: 'FVG',
          direction: 1,
          startIndex: i,
          endIndex: i,
          top: bar.low,
          bottom: prevHigh,
          midline: (bar.low + prevHigh) / 2,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        },
        maxActivePerSide,
      );
      if (evicted) archived.push(evicted);
    }

    if (bar.high < prevLow && prevLow - bar.high >= minAtrMult * atrVal) {
      const evicted = pushActiveZone(
        active,
        {
          id: `fvg-bear-${i}`,
          zoneType: 'FVG',
          direction: -1,
          startIndex: i,
          endIndex: i,
          top: prevLow,
          bottom: bar.high,
          midline: (prevLow + bar.high) / 2,
          state: 'active',
          mitigatedIndex: null,
          invertedIndex: null,
        },
        maxActivePerSide,
      );
      if (evicted) archived.push(evicted);
    }
  }

  const all = archived.concat(active);
  all.sort((a, b) => {
    if (a.startIndex !== b.startIndex) return a.startIndex - b.startIndex;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return all;
}
