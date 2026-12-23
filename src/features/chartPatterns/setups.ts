import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { ChartPatternPivot } from '@/features/chartPatterns/types';
import { averageRange, averageVolume, candleRange, findLocalPivots, findSwingPivots, hasDownTrend, hasUpTrend, highestHigh, isRangeBound, linearSlope, lowestLow, retracementDepthPct, round } from '@/features/chartPatterns/primitives';
import { REVERSAL_LOOKBACK_BARS, STRUCTURE_LOOKBACK_BARS, CUP_HANDLE_LOOKBACK_BARS, CUP_RANGE_MIN_BARS, CUP_RANGE_MIN_DEPTH_PCT, CUP_MID_RETURN_DEPTH_SHARE, CUP_MIN_DEEP_CLOSES_PCT, VCP_MIN_BASE_BARS, VCP_MAX_BASE_BARS, VCP_MAX_FIRST_HIGH_GAP, VCP_MIN_BARS_BETWEEN_HIGHS, BASE_ON_BASE_MAX_FIRST_BARS, BASE_ON_BASE_MIN_FIRST_BARS, MAJOR_BASE_MIN_BARS, MAJOR_BASE_LOOKBACK_BARS, MAJOR_BASE_MIN_SPAN_BARS, MAJOR_BASE_MAX_SPAN_BARS, MAJOR_PIVOT_SCALES, MEDIUM_REVERSAL_MIN_BARS, MEDIUM_REVERSAL_LOOKBACK_BARS, MEDIUM_REVERSAL_MIN_SPAN_BARS, MEDIUM_REVERSAL_MAX_SPAN_BARS, MEDIUM_REVERSAL_MIN_PIVOT_SPACING_BARS, MEDIUM_REVERSAL_MAX_BREAKOUT_BARS, MEDIUM_PIVOT_SCALES, MEDIUM_WEDGE_MIN_BARS, MEDIUM_WEDGE_LOOKBACK_BARS, MEDIUM_WEDGE_MIN_LINE_SPAN_BARS, MEDIUM_WEDGE_MAX_GAP_RATIO, MEDIUM_WEDGE_MAX_APEX_MULTIPLE } from '@/features/chartPatterns/constants';
import { movePct, averageClose, averageSegmentRange, segmentWidth, isLongDirectionalCandle, isSharpPivot, isRoundedPivot, countTouches, pivotsComparable, pricesComparable, pivotsHaveSpacing, indexOfLowestLow, indexOfHighestHigh } from '@/features/chartPatterns/shared';

export function latestPair(bars: EodBar[]): { today: EodBar; previous: EodBar } | null {
  if (bars.length < 2) return null;
  return {
    today: bars[bars.length - 1],
    previous: bars[bars.length - 2],
  };
}

export function latestComparablePivotSetup(
  bars: EodBar[],
  kind: 'high' | 'low',
  count: 2 | 3,
): {
  patternBars: EodBar[];
  latest: EodBar;
  pivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
} | null {
  const shortMatch = evalComparablePivotSetup(bars, kind, count, 'short');
  if (shortMatch) return shortMatch;
  if (bars.length >= MAJOR_BASE_MIN_BARS) {
    const majorMatch = evalComparablePivotSetup(bars, kind, count, 'major');
    if (majorMatch) return majorMatch;
  }
  // MED01: tried last, so every short and major match stays exactly as it was.
  return evalComparablePivotSetup(bars, kind, count, 'medium');
}

type ComparablePivotScale = 'short' | 'medium' | 'major';
type ComparablePivot = { index: number; date: string; price: number; kind: 'high' | 'low' };

function evalComparablePivotSetup(
  bars: EodBar[],
  kind: 'high' | 'low',
  count: 2 | 3,
  scale: ComparablePivotScale,
): {
  patternBars: EodBar[];
  latest: EodBar;
  pivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
} | null {
  const majorScale = scale === 'major';
  const mediumScale = scale === 'medium';
  if (bars.length < (majorScale ? MAJOR_BASE_MIN_BARS : mediumScale ? MEDIUM_REVERSAL_MIN_BARS : 12)) return null;
  const patternBars = bars.slice(
    -(majorScale ? MAJOR_BASE_LOOKBACK_BARS : mediumScale ? MEDIUM_REVERSAL_LOOKBACK_BARS : REVERSAL_LOOKBACK_BARS),
  );
  const latest = patternBars[patternBars.length - 1];
  const pivotSource = patternBars.slice(0, -1);
  const rawPivots = majorScale || mediumScale
    ? findSwingPivots(pivotSource, {
        scales: majorScale ? MAJOR_PIVOT_SCALES : MEDIUM_PIVOT_SCALES,
        minMovePct: 4,
        atrPeriod: 14,
        atrMultiplier: 2,
      })
        .map(({ index, date, price, kind: pivotKind }) => ({ index, date, price, kind: pivotKind }))
    : findLocalPivots(pivotSource, 2);
  const kindPivots: ComparablePivot[] = rawPivots.filter((pivot) => pivot.kind === kind);
  if (kindPivots.length < count) return null;
  const lastPivots = kindPivots.slice(-count);
  if (comparablePivotsValid(patternBars, kind, count, scale, lastPivots)) {
    return { patternBars, latest, pivots: lastPivots };
  }
  if (!mediumScale) return null;
  // MED02: the last swing lows (highs) can be dips inside the pattern rather than its
  // bottoms (tops). Keep the latest swing pivot and search back, nearest first, for
  // comparable earlier ones with no bar between beyond the outermost of them.
  const lastPivot = kindPivots[kindPivots.length - 1];
  const withinSpan = (pivot: ComparablePivot) => lastPivot.index - pivot.index <= MEDIUM_REVERSAL_MAX_SPAN_BARS;
  for (let j = kindPivots.length - 2; j >= 0 && withinSpan(kindPivots[j]); j -= 1) {
    if (count === 2) {
      const candidate = [kindPivots[j], lastPivot];
      if (noBarBeyondPivots(patternBars, kind, candidate)
        && comparablePivotsValid(patternBars, kind, count, scale, candidate)) {
        return { patternBars, latest, pivots: candidate };
      }
      continue;
    }
    for (let k = j - 1; k >= 0 && withinSpan(kindPivots[k]); k -= 1) {
      const candidate = [kindPivots[k], kindPivots[j], lastPivot];
      if (noBarBeyondPivots(patternBars, kind, candidate)
        && comparablePivotsValid(patternBars, kind, count, scale, candidate)) {
        return { patternBars, latest, pivots: candidate };
      }
    }
  }
  return null;
}

/** MED02: no bar strictly between the first and last pivot trades beyond the outermost pivot. */
function noBarBeyondPivots(patternBars: EodBar[], kind: 'high' | 'low', pivots: ComparablePivot[]): boolean {
  const between = patternBars.slice(pivots[0].index + 1, pivots[pivots.length - 1].index);
  if (kind === 'low') {
    const floor = Math.min(...pivots.map((pivot) => pivot.price));
    return between.every((bar) => bar.low >= floor);
  }
  const ceiling = Math.max(...pivots.map((pivot) => pivot.price));
  return between.every((bar) => bar.high <= ceiling);
}

/** The comparable-pivot rules for one candidate set (unchanged from the single-candidate check). */
function comparablePivotsValid(
  patternBars: EodBar[],
  kind: 'high' | 'low',
  count: 2 | 3,
  scale: ComparablePivotScale,
  pivots: ComparablePivot[],
): boolean {
  const majorScale = scale === 'major';
  const mediumScale = scale === 'medium';
  const tolerance = majorScale ? (count === 3 ? 3 : 3.5) : (count === 3 ? 2.5 : 3);
  if (!pivotsComparable(pivots, tolerance)) return false;
  if (!pivotsHaveSpacing(pivots, majorScale ? 15 : mediumScale ? MEDIUM_REVERSAL_MIN_PIVOT_SPACING_BARS : 3)) return false;
  const span = pivots[pivots.length - 1].index - pivots[0].index;
  if (majorScale) {
    if (span < MAJOR_BASE_MIN_SPAN_BARS || span > MAJOR_BASE_MAX_SPAN_BARS) return false;
    if (patternBars.length - 1 - pivots[pivots.length - 1].index > 25) return false;
  } else if (mediumScale) {
    if (span < MEDIUM_REVERSAL_MIN_SPAN_BARS || span > MEDIUM_REVERSAL_MAX_SPAN_BARS) return false;
    // Breakout within 40% of the pattern width (integer maths, as in Rust), 8 to 25 bars.
    const maxBreakoutBars = Math.min(MEDIUM_REVERSAL_MAX_BREAKOUT_BARS, Math.max(8, Math.floor((span * 2) / 5)));
    if (patternBars.length - 1 - pivots[pivots.length - 1].index > maxBreakoutBars) return false;
  } else {
    if (span > 140) return false;
    if (patternBars.length - 1 - pivots[pivots.length - 1].index > 8) return false;
  }
  const minRetracement = majorScale || mediumScale ? 4 : 2.5;
  const reactions: number[] = [];
  for (let i = 0; i < pivots.length - 1; i += 1) {
    const seg = patternBars.slice(pivots[i].index + 1, pivots[i + 1].index);
    const reaction = kind === 'high' ? lowestLow(seg) : highestHigh(seg);
    if (reaction === null) return false;
    if (kind === 'high' && reaction >= Math.min(pivots[i].price, pivots[i + 1].price)) return false;
    if (kind === 'low' && reaction <= Math.max(pivots[i].price, pivots[i + 1].price)) return false;
    if (retracementDepthPct(pivots[i].price, pivots[i + 1].price, reaction) < minRetracement) return false;
    const segHeight = Math.abs((pivots[i].price + pivots[i + 1].price) / 2 - reaction);
    const symmetryRatio = segHeight > 0 ? Math.abs(pivots[i].price - pivots[i + 1].price) / segHeight : 1;
    if (symmetryRatio > 0.35) return false;
    reactions.push(reaction);
  }
  if (reactions.length === 2 && !pricesComparable(reactions, 6)) return false;

  const barsBetween = patternBars.slice(pivots[0].index, pivots[pivots.length - 1].index + 1);
  if (barsBetween.length >= 3) {
    const intervening = kind === 'high' ? lowestLow(barsBetween) : highestHigh(barsBetween);
    if (intervening !== null) {
      const depth = retracementDepthPct(pivots[0].price, pivots[pivots.length - 1].price, intervening);
      if (depth < 2) return false;
    }
  }

  return true;
}

export function latestVReversalSetup(
  bars: EodBar[],
  kind: 'bottom' | 'top',
): {
  patternBars: EodBar[];
  latest: EodBar;
  previous: EodBar;
  extreme: EodBar;
  extremeIndex: number;
  movePct: number;
} | null {
  if (bars.length < 15) return null;
  const patternBars = bars.slice(-25);
  const latest = patternBars[patternBars.length - 1];
  const previous = patternBars[patternBars.length - 2];
  const source = patternBars.slice(0, -1);
  const extremeIndex = kind === 'bottom'
    ? indexOfLowestLow(source)
    : indexOfHighestHigh(source);
  if (extremeIndex < source.length - 8 || extremeIndex > source.length - 1) return null;
  const extreme = source[extremeIndex];
  const first = patternBars[0];
  if (first.close <= 0) return null;

  if (kind === 'bottom') {
    const declinePct = (1 - extreme.low / first.close) * 100;
    if (declinePct < 10 || latest.close <= previous.high || latest.close <= latest.open) return null;
    return { patternBars, latest, previous, extreme, extremeIndex, movePct: round(declinePct, 2) };
  }

  const advancePct = (extreme.high / first.close - 1) * 100;
  if (advancePct < 10 || latest.close >= previous.low || latest.close >= latest.open) return null;
  return { patternBars, latest, previous, extreme, extremeIndex, movePct: round(advancePct, 2) };
}

export function latestHornSetup(
  bars: EodBar[],
  kind: 'bottom' | 'top',
): {
  pivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  level: number;
} | null {
  const pivotKind = kind === 'bottom' ? 'low' : 'high';
  const setup = latestComparablePivotSetup(bars, pivotKind, 2);
  if (!setup) return null;
  const [first, second] = setup.pivots;
  if (second.index - first.index > 8) return null;
  const avgRangePeriod = Math.min(14, Math.max(2, setup.patternBars.length - 1));
  const avgRange = averageRange(setup.patternBars, avgRangePeriod, true);
  if (!avgRange) return null;
  const firstBar = setup.patternBars[first.index];
  const secondBar = setup.patternBars[second.index];
  if (candleRange(firstBar) < avgRange * 1.15 || candleRange(secondBar) < avgRange * 1.15) return null;

  const barsBetween = setup.patternBars.slice(first.index + 1, second.index);
  const level = kind === 'bottom' ? highestHigh(barsBetween) : lowestLow(barsBetween);
  if (level === null) return null;
  if (kind === 'bottom' && setup.latest.close <= level) return null;
  if (kind === 'top' && setup.latest.close >= level) return null;
  return { pivots: setup.pivots, level };
}

export function latestRangeSetup(
  bars: EodBar[],
  period: number,
): {
  baseBars: EodBar[];
  latest: EodBar;
  support: number;
  resistance: number;
  widthPct: number;
} | null {
  if (bars.length < period + 1) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(-(period + 1), -1);
  const resistance = highestHigh(baseBars);
  const support = lowestLow(baseBars);
  if (resistance === null || support === null || resistance <= support) return null;
  const midpoint = (resistance + support) / 2;
  const widthPct = midpoint > 0 ? ((resistance - support) / midpoint) * 100 : 0;
  if (widthPct < 3 || widthPct > 18) return null;
  if (!isRangeBound(baseBars, 18)) return null;
  return {
    baseBars,
    latest,
    support,
    resistance,
    widthPct: round(widthPct, 2),
  };
}

export function latestTriangleSetup(
  bars: EodBar[],
  kind: 'ascending' | 'descending',
): {
  baseBars: EodBar[];
  latest: EodBar;
  resistance: number;
  support: number;
  highPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  lowPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  highSlope: number;
  lowSlope: number;
  resistanceTouches: number;
  supportTouches: number;
} | null {
  const shortMatch = evalTriangleSetup(bars, kind, false);
  if (shortMatch) return shortMatch;
  if (bars.length >= MAJOR_BASE_MIN_BARS) {
    return evalTriangleSetup(bars, kind, true);
  }
  return null;
}

function evalTriangleSetup(
  bars: EodBar[],
  kind: 'ascending' | 'descending',
  majorScale: boolean,
): {
  baseBars: EodBar[];
  latest: EodBar;
  resistance: number;
  support: number;
  highPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  lowPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  highSlope: number;
  lowSlope: number;
  resistanceTouches: number;
  supportTouches: number;
} | null {
  if (bars.length < (majorScale ? MAJOR_BASE_MIN_BARS : 12)) return null;
  const latest = bars[bars.length - 1];
  const lookback = majorScale ? MAJOR_BASE_LOOKBACK_BARS : STRUCTURE_LOOKBACK_BARS;
  const baseBars = bars.slice(-lookback - 1, -1);
  if (baseBars.length < 12) return null;
  const resistance = highestHigh(baseBars);
  const support = lowestLow(baseBars);
  if (resistance === null || support === null) return null;
  const pivots = majorScale
    ? findSwingPivots(baseBars, { scales: MAJOR_PIVOT_SCALES, minMovePct: 3, atrPeriod: 14, atrMultiplier: 1.5 })
        .map(({ index, date, price, kind: pivotKind }) => ({ index, date, price, kind: pivotKind }))
    : findLocalPivots(baseBars, 1);
  const highPivots = pivots.filter((pivot) => pivot.kind === 'high').slice(-4);
  const lowPivots = pivots.filter((pivot) => pivot.kind === 'low').slice(-4);
  const highSlope = highPivots.length >= 2 ? linearSlope(highPivots.map((pivot) => ({ x: pivot.index, y: pivot.price }))) : 0;
  const lowSlope = lowPivots.length >= 2 ? linearSlope(lowPivots.map((pivot) => ({ x: pivot.index, y: pivot.price }))) : 0;
  if (highSlope === null || lowSlope === null) return null;
  const resistanceTouches = countTouches(baseBars, 'high', resistance, 2);
  const supportTouches = countTouches(baseBars, 'low', support, 2);

  if (kind === 'ascending') {
    if (lowPivots.length < 2) return null;
    if (majorScale && lowPivots[lowPivots.length - 1].index - lowPivots[0].index < MAJOR_BASE_MIN_SPAN_BARS) return null;
    if (resistanceTouches < 2 || lowSlope <= 0) return null;
    const initWidth = resistance - lowPivots[0].price;
    const finalWidth = resistance - lowPivots[lowPivots.length - 1].price;
    if (initWidth <= 0 || (initWidth - finalWidth) / initWidth < 0.2) return null;
  } else {
    if (highPivots.length < 2) return null;
    if (majorScale && highPivots[highPivots.length - 1].index - highPivots[0].index < MAJOR_BASE_MIN_SPAN_BARS) return null;
    if (supportTouches < 2 || highSlope >= 0) return null;
    const initWidth = highPivots[0].price - support;
    const finalWidth = highPivots[highPivots.length - 1].price - support;
    if (initWidth <= 0 || (initWidth - finalWidth) / initWidth < 0.2) return null;
  }

  return {
    baseBars,
    latest,
    resistance,
    support,
    highPivots,
    lowPivots,
    highSlope,
    lowSlope,
    resistanceTouches,
    supportTouches,
  };
}

export function latestSymmetricalTriangleSetup(
  bars: EodBar[],
): {
  baseBars: EodBar[];
  latest: EodBar;
  highPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  lowPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  highSlope: number;
  lowSlope: number;
  upperLevel: number;
  lowerLevel: number;
} | null {
  const shortMatch = evalSymmetricalTriangleSetup(bars, false);
  if (shortMatch) return shortMatch;
  if (bars.length >= MAJOR_BASE_MIN_BARS) {
    return evalSymmetricalTriangleSetup(bars, true);
  }
  return null;
}

function evalSymmetricalTriangleSetup(
  bars: EodBar[],
  majorScale: boolean,
): {
  baseBars: EodBar[];
  latest: EodBar;
  highPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  lowPivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  highSlope: number;
  lowSlope: number;
  upperLevel: number;
  lowerLevel: number;
} | null {
  if (bars.length < (majorScale ? MAJOR_BASE_MIN_BARS : 12)) return null;
  const latest = bars[bars.length - 1];
  const lookback = majorScale ? MAJOR_BASE_LOOKBACK_BARS : STRUCTURE_LOOKBACK_BARS;
  const baseBars = bars.slice(-lookback - 1, -1);
  const pivots = majorScale
    ? findSwingPivots(baseBars, { scales: MAJOR_PIVOT_SCALES, minMovePct: 3, atrPeriod: 14, atrMultiplier: 1.5 })
        .map(({ index, date, price, kind: pivotKind }) => ({ index, date, price, kind: pivotKind }))
    : findLocalPivots(baseBars, 1);
  const highPivots = pivots.filter((pivot) => pivot.kind === 'high').slice(-4);
  const lowPivots = pivots.filter((pivot) => pivot.kind === 'low').slice(-4);
  if (highPivots.length < 2 || lowPivots.length < 2) return null;
  if (majorScale) {
    const startIdx = Math.min(highPivots[0].index, lowPivots[0].index);
    const endIdx = Math.max(highPivots[highPivots.length - 1].index, lowPivots[lowPivots.length - 1].index);
    if (endIdx - startIdx < MAJOR_BASE_MIN_SPAN_BARS) return null;
  }
  const highSlope = linearSlope(highPivots.map((pivot) => ({ x: pivot.index, y: pivot.price })));
  const lowSlope = linearSlope(lowPivots.map((pivot) => ({ x: pivot.index, y: pivot.price })));
  if (highSlope === null || lowSlope === null || highSlope >= 0 || lowSlope <= 0) return null;
  const upperLevel = highPivots[highPivots.length - 1].price;
  const lowerLevel = lowPivots[lowPivots.length - 1].price;
  if (upperLevel <= lowerLevel) return null;
  const initWidth = highPivots[0].price - lowPivots[0].price;
  const finalWidth = upperLevel - lowerLevel;
  if (initWidth <= 0 || (initWidth - finalWidth) / initWidth < 0.2) return null;
  return {
    baseBars,
    latest,
    highPivots,
    lowPivots,
    highSlope,
    lowSlope,
    upperLevel,
    lowerLevel,
  };
}

export interface WedgeSetup {
  baseBars: EodBar[];
  latest: EodBar;
  upperLevel: number;
  lowerLevel: number;
  highSlope: number;
  lowSlope: number;
  rangeRatio: number;
  /** MW01: the medium pass's boundary lines, from their first touch to the latest bar. */
  lines?: {
    upper: { start: { date: string; price: number }; end: { date: string; price: number } };
    lower: { start: { date: string; price: number }; end: { date: string; price: number } };
  };
}

export function latestWedgeSetup(bars: EodBar[], kind: 'falling' | 'rising'): WedgeSetup | null {
  // MW01: the medium pass is tried only when the short pass found nothing, so every
  // short-pass wedge stays exactly as it was.
  return evalShortWedgeSetup(bars, kind) ?? evalMediumWedgeSetup(bars, kind);
}

/**
 * MW01: a wedge of 31-160 bars before the latest bar. Its start is a bar whose low (rising)
 * or high (falling) no later bar in the window goes beyond. The two lines run along the
 * outside of the bars:
 * - rising: the lower line from the start low with the least slope that keeps every later
 *   low on or above it; the upper line into the window's highest high with the least slope
 *   that keeps every earlier high on or below it;
 * - falling: the mirror image (upper line from the start high, lower line into the lowest low).
 * Both lines rise (fall), the lower (upper) is steeper, each spans at least 30 bars, the gap
 * at the last base bar is at most 60% of the gap at the start, and the lines meet within
 * 1.5 window lengths. Windows are tried longest first. Levels are the lines' values on the
 * latest bar, so a close beyond the lower (upper) line is the breakout.
 */
function evalMediumWedgeSetup(bars: EodBar[], kind: 'falling' | 'rising'): WedgeSetup | null {
  if (bars.length < MEDIUM_WEDGE_MIN_BARS + 1) return null;
  const rising = kind === 'rising';
  const latest = bars[bars.length - 1];
  const base = bars.slice(-(MEDIUM_WEDGE_LOOKBACK_BARS + 1), -1);
  const end = base.length - 1;
  const startPrice = (i: number) => (rising ? base[i].low : base[i].high);
  const peakPrice = (i: number) => (rising ? base[i].high : base[i].low);
  // Bars whose low (high) no later bar goes beyond, in time order (longest window first).
  const starts: number[] = [];
  let extreme = Number.POSITIVE_INFINITY;
  for (let i = end; i >= 0; i -= 1) {
    const value = rising ? base[i].low : -base[i].high;
    if (value < extreme) {
      starts.push(i);
      extreme = value;
    }
  }
  starts.reverse();

  for (const s of starts) {
    const n = end - s + 1;
    if (n < MEDIUM_WEDGE_MIN_BARS || n > MEDIUM_WEDGE_LOOKBACK_BARS) continue;
    // The window's highest high (rising) or lowest low (falling), earliest on a tie.
    let a = s;
    for (let i = s + 1; i <= end; i += 1) {
      if (rising ? peakPrice(i) > peakPrice(a) : peakPrice(i) < peakPrice(a)) a = i;
    }
    if (a === s) continue;
    // Line from the start bar: least (rising) / greatest (falling) slope to any later bar.
    let startSlope = 0;
    let startPartner = -1;
    for (let i = s + 1; i <= end; i += 1) {
      const slope = (startPrice(i) - startPrice(s)) / (i - s);
      if (startPartner < 0 || (rising ? slope < startSlope : slope > startSlope)) {
        startSlope = slope;
        startPartner = i;
      }
    }
    // Line into bar `a`: least (rising) / greatest (falling) slope from any earlier bar.
    let peakSlope = 0;
    let peakPartner = -1;
    for (let i = s; i < a; i += 1) {
      const slope = (peakPrice(a) - peakPrice(i)) / (a - i);
      if (peakPartner < 0 || (rising ? slope < peakSlope : slope > peakSlope)) {
        peakSlope = slope;
        peakPartner = i;
      }
    }
    const upperSlope = rising ? peakSlope : startSlope;
    const lowerSlope = rising ? startSlope : peakSlope;
    if (rising ? !(upperSlope > 0 && lowerSlope > upperSlope) : !(lowerSlope < 0 && upperSlope < lowerSlope)) continue;
    if (startPartner - s < MEDIUM_WEDGE_MIN_LINE_SPAN_BARS || a - peakPartner < MEDIUM_WEDGE_MIN_LINE_SPAN_BARS) continue;
    const startLineAt = (x: number) => startPrice(s) + startSlope * (x - s);
    const peakLineAt = (x: number) => peakPrice(a) + peakSlope * (x - a);
    const upperAt = rising ? peakLineAt : startLineAt;
    const lowerAt = rising ? startLineAt : peakLineAt;
    const gapStart = upperAt(s) - lowerAt(s);
    const gapEnd = upperAt(end) - lowerAt(end);
    if (!(gapStart > 0 && gapEnd > 0) || gapEnd / gapStart > MEDIUM_WEDGE_MAX_GAP_RATIO) continue;
    const barsToApex = gapEnd / (lowerSlope - upperSlope);
    if (!(barsToApex > 0 && barsToApex <= MEDIUM_WEDGE_MAX_APEX_MULTIPLE * n)) continue;

    const latestIndex = end + 1;
    const upperLevel = round(upperAt(latestIndex), 4);
    const lowerLevel = round(lowerAt(latestIndex), 4);
    const upperStart = rising ? peakPartner : s;
    const lowerStart = rising ? s : peakPartner;
    return {
      baseBars: base.slice(s),
      latest,
      upperLevel,
      lowerLevel,
      highSlope: upperSlope,
      lowSlope: lowerSlope,
      rangeRatio: round(gapEnd / gapStart, 4),
      lines: {
        upper: {
          start: { date: base[upperStart].date, price: round(upperAt(upperStart), 4) },
          end: { date: latest.date, price: upperLevel },
        },
        lower: {
          start: { date: base[lowerStart].date, price: round(lowerAt(lowerStart), 4) },
          end: { date: latest.date, price: lowerLevel },
        },
      },
    };
  }
  return null;
}

function evalShortWedgeSetup(bars: EodBar[], kind: 'falling' | 'rising'): WedgeSetup | null {
  if (bars.length < 14) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(-18, -1);
  if (baseBars.length < 12) return null;
  const highSlope = linearSlope(baseBars.map((bar) => bar.high));
  const lowSlope = linearSlope(baseBars.map((bar) => bar.low));
  if (highSlope === null || lowSlope === null) return null;
  const firstRange = averageSegmentRange(baseBars.slice(0, 5));
  const lastRange = averageSegmentRange(baseBars.slice(-5));
  if (firstRange <= 0 || lastRange <= 0) return null;
  const rangeRatio = lastRange / firstRange;
  if (rangeRatio > 0.75) return null;
  const upperLevel = highestHigh(baseBars.slice(-5));
  const lowerLevel = lowestLow(baseBars.slice(-5));
  if (upperLevel === null || lowerLevel === null || upperLevel <= lowerLevel) return null;
  const pivots = findLocalPivots(baseBars, 1);
  const highPivots = pivots.filter((p) => p.kind === 'high');
  const lowPivots = pivots.filter((p) => p.kind === 'low');
  const upperStartIndex = highPivots.length >= 2 ? highPivots[0].index : 0;
  const upperEndIndex = highPivots.length >= 2 ? highPivots[highPivots.length - 1].index : baseBars.length - 1;
  const lowerStartIndex = lowPivots.length >= 2 ? lowPivots[0].index : 0;
  const lowerEndIndex = lowPivots.length >= 2 ? lowPivots[lowPivots.length - 1].index : baseBars.length - 1;
  if (upperEndIndex <= upperStartIndex || lowerEndIndex <= lowerStartIndex) return null;
  const upperStartPrice = highPivots.length >= 2 ? highPivots[0].price : baseBars[0].high;
  const upperEndPrice = highPivots.length >= 2 ? highPivots[highPivots.length - 1].price : upperLevel;
  const lowerStartPrice = lowPivots.length >= 2 ? lowPivots[0].price : baseBars[0].low;
  const lowerEndPrice = lowPivots.length >= 2 ? lowPivots[lowPivots.length - 1].price : lowerLevel;
  const upperLineSlope = (upperEndPrice - upperStartPrice) / (upperEndIndex - upperStartIndex);
  const lowerLineSlope = (lowerEndPrice - lowerStartPrice) / (lowerEndIndex - lowerStartIndex);
  if (kind === 'falling') {
    if (!(upperLineSlope < 0 && lowerLineSlope < 0 && upperLineSlope < lowerLineSlope)) return null;
  } else if (!(upperLineSlope > 0 && lowerLineSlope > 0 && lowerLineSlope > upperLineSlope)) {
    return null;
  }
  for (let i = 0; i < baseBars.length; i += 1) {
    const upperAt = upperStartPrice + upperLineSlope * (i - upperStartIndex);
    const lowerAt = lowerStartPrice + lowerLineSlope * (i - lowerStartIndex);
    if (upperAt <= lowerAt) return null;
    if (baseBars[i].high > upperAt * 1.005 || baseBars[i].low < lowerAt * 0.995) return null;
  }

  if (kind === 'falling') {
    if (!(highSlope < 0 && lowSlope < 0 && highSlope < lowSlope)) return null;
  } else if (!(highSlope > 0 && lowSlope > 0 && lowSlope > highSlope)) {
    return null;
  }

  return {
    baseBars,
    latest,
    upperLevel,
    lowerLevel,
    highSlope,
    lowSlope,
    rangeRatio: round(rangeRatio, 4),
  };
}

export function latestDiamondSetup(
  bars: EodBar[],
): {
  baseBars: EodBar[];
  latest: EodBar;
  support: number;
  resistance: number;
  earlyWidth: number;
  middleWidth: number;
  finalWidth: number;
} | null {
  if (bars.length < 19) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(-19, -1);
  if (baseBars.length < 18) return null;
  const early = baseBars.slice(0, 6);
  const middle = baseBars.slice(6, 12);
  const final = baseBars.slice(12);
  const earlyWidth = segmentWidth(early);
  const middleWidth = segmentWidth(middle);
  const finalWidth = segmentWidth(final);
  if (earlyWidth === null || middleWidth === null || finalWidth === null) return null;
  if (middleWidth < earlyWidth * 1.25 || finalWidth > middleWidth * 0.75) return null;
  if (finalWidth < earlyWidth * 0.55) return null;
  const support = lowestLow(final);
  const resistance = highestHigh(final);
  if (support === null || resistance === null || resistance <= support) return null;
  return {
    baseBars,
    latest,
    support,
    resistance,
    earlyWidth: round(earlyWidth, 4),
    middleWidth: round(middleWidth, 4),
    finalWidth: round(finalWidth, 4),
  };
}

export function latestBroadeningSetup(
  bars: EodBar[],
): {
  baseBars: EodBar[];
  latest: EodBar;
  support: number;
  resistance: number;
  highSlope: number;
  lowSlope: number;
  rangeRatio: number;
} | null {
  if (bars.length < 14) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(-18, -1);
  if (baseBars.length < 12) return null;
  const highSlope = linearSlope(baseBars.map((bar) => bar.high));
  const lowSlope = linearSlope(baseBars.map((bar) => bar.low));
  if (highSlope === null || lowSlope === null || highSlope <= 0 || lowSlope >= 0) return null;
  const firstRange = averageSegmentRange(baseBars.slice(0, 5));
  const lastRange = averageSegmentRange(baseBars.slice(-5));
  if (firstRange <= 0 || lastRange <= 0) return null;
  const rangeRatio = lastRange / firstRange;
  if (rangeRatio < 1.25) return null;
  const support = lowestLow(baseBars);
  const resistance = highestHigh(baseBars);
  if (support === null || resistance === null || resistance <= support) return null;
  return {
    baseBars,
    latest,
    support,
    resistance,
    highSlope,
    lowSlope,
    rangeRatio: round(rangeRatio, 4),
  };
}

export function latestBumpRunSetup(
  bars: EodBar[],
  kind: 'bottom' | 'top',
): {
  patternBars: EodBar[];
  latest: EodBar;
  leadSlope: number;
  bumpSlope: number;
  breakoutLevel: number;
  extreme: number;
} | null {
  if (bars.length < 20) return null;
  const patternBars = bars.slice(-20);
  const latest = patternBars[patternBars.length - 1];
  const source = patternBars.slice(0, -1);
  const lead = source.slice(0, 7);
  const bump = source.slice(7, 14);
  const run = source.slice(14);
  if (lead.length < 6 || bump.length < 6 || run.length < 4) return null;
  const leadSlope = linearSlope(lead.map((bar) => bar.close));
  const bumpSlope = linearSlope(bump.map((bar) => bar.close));
  if (leadSlope === null || bumpSlope === null) return null;

  if (kind === 'bottom') {
    const breakoutLevel = highestHigh(run);
    const extreme = lowestLow([...bump, ...run]);
    if (breakoutLevel === null || extreme === null) return null;
    if (!(leadSlope < 0 && bumpSlope < leadSlope * 1.6)) return null;
    if (latest.close <= breakoutLevel || latest.close <= latest.open) return null;
    return { patternBars, latest, leadSlope, bumpSlope, breakoutLevel, extreme };
  }

  const breakoutLevel = lowestLow(run);
  const extreme = highestHigh([...bump, ...run]);
  if (breakoutLevel === null || extreme === null) return null;
  if (!(leadSlope > 0 && bumpSlope > leadSlope * 1.6)) return null;
  if (latest.close >= breakoutLevel || latest.close >= latest.open) return null;
  return { patternBars, latest, leadSlope, bumpSlope, breakoutLevel, extreme };
}

export function latestBlowOffTopSetup(
  bars: EodBar[],
): {
  patternBars: EodBar[];
  latest: EodBar;
  advancePct: number;
  volumeRatio: number | null;
  spikeHigh: number;
  previousLow: number;
} | null {
  if (bars.length < 16) return null;
  const patternBars = bars.slice(-16);
  const latest = patternBars[patternBars.length - 1];
  const previous = patternBars[patternBars.length - 2];
  const prior = patternBars.slice(0, -1);
  if (!hasUpTrend(prior, 18)) return null;
  const avgRange = averageRange(patternBars, 10, true);
  const avgVolume = averageVolume(patternBars, 10, true);
  if (avgRange === null || candleRange(latest) < avgRange * 1.45) return null;
  const volumeRatio = avgVolume && avgVolume > 0 ? latest.volume / avgVolume : null;
  if (volumeRatio !== null && volumeRatio < 1.7) return null;
  if (latest.high <= previous.high || latest.close >= latest.open || latest.close >= previous.low) return null;
  return {
    patternBars,
    latest,
    advancePct: round(movePct(prior), 2),
    volumeRatio: volumeRatio === null ? null : round(volumeRatio, 2),
    spikeHigh: latest.high,
    previousLow: previous.low,
  };
}

export function latestThreeMethodsSetup(
  bars: EodBar[],
  direction: 'bullish' | 'bearish',
): {
  first: EodBar;
  middle: EodBar[];
  latest: EodBar;
} | null {
  if (bars.length < 5) return null;
  const patternBars = bars.slice(-5);
  const [first, second, third, fourth, latest] = patternBars;
  const middle = [second, third, fourth];
  if (!isLongDirectionalCandle(first, direction)) return null;
  const contained = middle.every((bar) => bar.high < first.high && bar.low > first.low && candleRange(bar) < candleRange(first) * 0.7);
  if (!contained) return null;
  if (direction === 'bullish') {
    if (latest.close <= latest.open || latest.close <= first.high) return null;
  } else if (latest.close >= latest.open || latest.close >= first.low) {
    return null;
  }
  return { first, middle, latest };
}

export function latestMatHoldSetup(
  bars: EodBar[],
  direction: 'bullish' | 'bearish',
): {
  first: EodBar;
  middle: EodBar[];
  latest: EodBar;
  breakoutLevel: number;
  holdLevel: number;
} | null {
  if (bars.length < 5) return null;
  const patternBars = bars.slice(-5);
  const [first, second, third, fourth, latest] = patternBars;
  const middle = [second, third, fourth];
  if (!isLongDirectionalCandle(first, direction)) return null;

  if (direction === 'bullish') {
    const breakoutLevel = highestHigh([first, ...middle]);
    const holdLevel = Math.max(first.open, first.low);
    if (breakoutLevel === null) return null;
    if (!middle.every((bar) => bar.low >= holdLevel && bar.close >= first.open)) return null;
    if (latest.close <= latest.open || latest.close <= breakoutLevel) return null;
    return { first, middle, latest, breakoutLevel, holdLevel };
  }

  const breakoutLevel = lowestLow([first, ...middle]);
  const holdLevel = Math.min(first.open, first.high);
  if (breakoutLevel === null) return null;
  if (!middle.every((bar) => bar.high <= holdLevel && bar.close <= first.open)) return null;
  if (latest.close >= latest.open || latest.close >= breakoutLevel) return null;
  return { first, middle, latest, breakoutLevel, holdLevel };
}

export function latestContinuationSetup(
  bars: EodBar[],
  direction: 'bullish' | 'bearish',
  shape: 'flag' | 'pennant',
): {
  poleBars: EodBar[];
  consolidationBars: EodBar[];
  latest: EodBar;
  poleMovePct: number;
  breakoutLevel: number;
  closeSlope: number;
  highSlope: number;
  lowSlope: number;
} | null {
  if (bars.length < 13) return null;
  const latest = bars[bars.length - 1];
  const patternBars = bars.slice(-18);
  const source = patternBars.slice(0, -1);
  const poleBars = source.slice(0, 7);
  const consolidationBars = source.slice(7);
  if (poleBars.length < 5 || consolidationBars.length < 5) return null;

  const poleMovePct = movePct(poleBars);
  if (direction === 'bullish' && poleMovePct < 8) return null;
  if (direction === 'bearish' && poleMovePct > -8) return null;

  const closeSlope = linearSlope(consolidationBars.map((bar) => bar.close));
  const highSlope = linearSlope(consolidationBars.map((bar) => bar.high));
  const lowSlope = linearSlope(consolidationBars.map((bar) => bar.low));
  if (closeSlope === null || highSlope === null || lowSlope === null) return null;

  const high = highestHigh(consolidationBars);
  const low = lowestLow(consolidationBars);
  if (high === null || low === null) return null;
  const poleHeight = Math.abs(poleBars[poleBars.length - 1].close - poleBars[0].close);
  if (poleHeight <= 0 || high - low > poleHeight * 0.8) return null;

  if (shape === 'flag') {
    if (direction === 'bullish' && closeSlope > 0) return null;
    if (direction === 'bearish' && closeSlope < 0) return null;
  } else {
    if (!(highSlope < 0 && lowSlope > 0)) return null;
  }

  if (direction === 'bullish') {
    if (latest.close <= high) return null;
    return { poleBars, consolidationBars, latest, poleMovePct: round(poleMovePct, 2), breakoutLevel: high, closeSlope, highSlope, lowSlope };
  }

  if (latest.close >= low) return null;
  return { poleBars, consolidationBars, latest, poleMovePct: round(poleMovePct, 2), breakoutLevel: low, closeSlope, highSlope, lowSlope };
}

export function latestChannelSetup(
  bars: EodBar[],
  direction: 'rising' | 'falling',
): {
  baseBars: EodBar[];
  latest: EodBar;
  highSlope: number;
  lowSlope: number;
  support: number;
  resistance: number;
  supportPivots: [ChartPatternPivot, ChartPatternPivot];
  resistancePivots: [ChartPatternPivot, ChartPatternPivot];
} | null {
  if (bars.length < 20) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(Math.max(0, bars.length - 140), -1);
  if (baseBars.length < 18) return null;

  const pivots = findLocalPivots(baseBars, 2);
  const supportPivots = latestDirectionalPivotPair(
    pivots.filter((pivot) => pivot.kind === 'low'),
    direction,
  );
  const resistancePivots = latestDirectionalPivotPair(
    pivots.filter((pivot) => pivot.kind === 'high'),
    direction,
  );
  if (!supportPivots || !resistancePivots) return null;

  const lowSlope = pivotSlope(supportPivots[0], supportPivots[1]);
  const highSlope = pivotSlope(resistancePivots[0], resistancePivots[1]);

  if (direction === 'rising') {
    if (highSlope <= 0 || lowSlope <= 0) return null;
  } else if (highSlope >= 0 || lowSlope >= 0) {
    return null;
  }

  // Near-parallel rails may be noisy, but a 2.5x slope difference is a wedge.
  const slopeRatio = Math.min(Math.abs(highSlope), Math.abs(lowSlope)) /
    Math.max(Math.abs(highSlope), Math.abs(lowSlope));
  if (!Number.isFinite(slopeRatio) || slopeRatio < 0.8) return null;
  const support = projectedPivotLinePrice(supportPivots[0], supportPivots[1], baseBars.length);
  const resistance = projectedPivotLinePrice(resistancePivots[0], resistancePivots[1], baseBars.length);
  if (resistance <= support) return null;
  const startIndex = Math.min(supportPivots[0].index, resistancePivots[0].index);
  const startWidth = projectedPivotLinePrice(resistancePivots[0], resistancePivots[1], startIndex) -
    projectedPivotLinePrice(supportPivots[0], supportPivots[1], startIndex);
  const endWidth = resistance - support;
  // Stable width across the actual pivot span separates a channel from a wedge.
  if (startWidth <= 0 || Math.abs(startWidth - endWidth) > (startWidth + endWidth) / 2 * 0.25) return null;
  const meanPrice = averageClose(baseBars.slice(startIndex));
  if (meanPrice <= 0) return null;
  const containmentTol = Math.max(endWidth * 0.12, meanPrice * 0.015);
  let containedBars = 0;
  const spanBars = baseBars.length - startIndex;
  for (let i = startIndex; i < baseBars.length; i += 1) {
    const upperAt = projectedPivotLinePrice(resistancePivots[0], resistancePivots[1], i);
    const lowerAt = projectedPivotLinePrice(supportPivots[0], supportPivots[1], i);
    if (baseBars[i].high <= upperAt + containmentTol && baseBars[i].low >= lowerAt - containmentTol) {
      containedBars += 1;
    }
  }
  if (spanBars <= 0 || containedBars / spanBars < 0.8) return null;
  const tolerance = Math.max((resistance - support) * 0.1, Math.abs(latest.close) * 0.005);
  if (latest.close < support - tolerance || latest.close > resistance + tolerance) return null;
  return {
    baseBars,
    latest,
    highSlope,
    lowSlope,
    support: round(support, 4),
    resistance: round(resistance, 4),
    supportPivots,
    resistancePivots,
  };
}

function latestDirectionalPivotPair(
  pivots: ChartPatternPivot[],
  direction: 'rising' | 'falling',
): [ChartPatternPivot, ChartPatternPivot] | null {
  for (let endIndex = pivots.length - 1; endIndex > 0; endIndex -= 1) {
    for (let startIndex = endIndex - 1; startIndex >= 0; startIndex -= 1) {
      const first = pivots[startIndex];
      const second = pivots[endIndex];
      if (second.index - first.index < 5) {
        continue;
      }
      const slope = pivotSlope(first, second);
      if ((direction === 'rising' && slope > 0) || (direction === 'falling' && slope < 0)) {
        return [first, second];
      }
    }
  }

  return null;
}

function pivotSlope(first: ChartPatternPivot, second: ChartPatternPivot): number {
  const span = second.index - first.index;
  if (span === 0) return 0;
  return (second.price - first.price) / span;
}

export function projectedPivotLinePrice(
  first: ChartPatternPivot,
  second: ChartPatternPivot,
  targetIndex: number,
): number {
  return first.price + pivotSlope(first, second) * (targetIndex - first.index);
}

export function latestHighTightFlagSetup(
  bars: EodBar[],
): {
  rallyBars: EodBar[];
  pullbackBars: EodBar[];
  latest: EodBar;
  rallyPct: number;
  pullbackPct: number;
  breakoutLevel: number;
  pullbackLow: number;
} | null {
  if (bars.length < 15) return null;
  const latest = bars[bars.length - 1];
  const source = bars.slice(-21, -1);
  const rallyBars = source.slice(0, 10);
  const pullbackBars = source.slice(10);
  if (rallyBars.length < 8 || pullbackBars.length < 4) return null;
  const rallyStart = rallyBars[0].close;
  const rallyHigh = highestHigh(rallyBars);
  const pullbackHigh = highestHigh(pullbackBars);
  const pullbackLow = lowestLow(pullbackBars);
  if (rallyStart <= 0 || rallyHigh === null || pullbackHigh === null || pullbackLow === null) return null;
  const rallyPct = ((rallyHigh / rallyStart) - 1) * 100;
  const pullbackPct = (1 - pullbackLow / rallyHigh) * 100;
  if (rallyPct < 100 || pullbackPct < 8 || pullbackPct > 35) return null;
  if (latest.close <= pullbackHigh) return null;
  return {
    rallyBars,
    pullbackBars,
    latest,
    rallyPct: round(rallyPct, 2),
    pullbackPct: round(pullbackPct, 2),
    breakoutLevel: pullbackHigh,
    pullbackLow,
  };
}

export function latestCoilSetup(
  bars: EodBar[],
): {
  baseBars: EodBar[];
  latest: EodBar;
  firstRange: number;
  latestRange: number;
  rangeRatio: number;
  support: number;
  resistance: number;
} | null {
  if (bars.length < 8) return null;
  const latest = bars[bars.length - 1];
  const baseBars = bars.slice(-9, -1);
  if (baseBars.length < 7) return null;
  const ranges = baseBars.map(candleRange);
  const rangeSlope = linearSlope(ranges);
  const firstRange = ranges[0];
  const latestRange = ranges[ranges.length - 1];
  if (rangeSlope === null || rangeSlope >= 0 || firstRange <= 0) return null;
  const rangeRatio = latestRange / firstRange;
  if (rangeRatio > 0.65) return null;
  const support = lowestLow(baseBars);
  const resistance = highestHigh(baseBars);
  if (support === null || resistance === null) return null;
  if (latest.close > resistance || latest.close < support) return null;
  return {
    baseBars,
    latest,
    firstRange: round(firstRange, 4),
    latestRange: round(latestRange, 4),
    rangeRatio: round(rangeRatio, 4),
    support,
    resistance,
  };
}

export function latestThreePivotSetup(
  bars: EodBar[],
  kind: 'rising-valleys' | 'falling-peaks',
): {
  patternBars: EodBar[];
  latest: EodBar;
  pivots: Array<{ index: number; date: string; price: number; kind: 'high' | 'low' }>;
  level: number;
} | null {
  if (bars.length < 14) return null;
  const patternBars = bars.slice(-REVERSAL_LOOKBACK_BARS);
  const latest = patternBars[patternBars.length - 1];
  const pivotSource = patternBars.slice(0, -1);
  const pivotKind = kind === 'rising-valleys' ? 'low' : 'high';
  const pivots = findLocalPivots(pivotSource, 2)
    .filter((pivot) => pivot.kind === pivotKind)
    .slice(-3);
  if (pivots.length !== 3 || !pivotsHaveSpacing(pivots, 3)) return null;
  if (patternBars.length - 1 - pivots[2].index > 6) return null;
  const seg1 = patternBars.slice(pivots[0].index + 1, pivots[1].index);
  const seg2 = patternBars.slice(pivots[1].index + 1, pivots[2].index);
  if (kind === 'rising-valleys') {
    if (!(pivots[1].price >= pivots[0].price * 1.008 && pivots[2].price >= pivots[1].price * 1.008)) return null;
    const peak1 = highestHigh(seg1);
    const peak2 = highestHigh(seg2);
    if (peak1 === null || peak2 === null) return null;
    if (retracementDepthPct(pivots[0].price, pivots[1].price, peak1) < 2 || retracementDepthPct(pivots[1].price, pivots[2].price, peak2) < 2) return null;
  } else {
    if (!(pivots[1].price <= pivots[0].price * 0.992 && pivots[2].price <= pivots[1].price * 0.992)) return null;
    const valley1 = lowestLow(seg1);
    const valley2 = lowestLow(seg2);
    if (valley1 === null || valley2 === null) return null;
    if (retracementDepthPct(pivots[0].price, pivots[1].price, valley1) < 2 || retracementDepthPct(pivots[1].price, pivots[2].price, valley2) < 2) return null;
  }
  if (kind === 'rising-valleys') {
    if (!(pivots[0].price < pivots[1].price && pivots[1].price < pivots[2].price)) return null;
    const resistance = highestHigh(patternBars.slice(pivots[0].index + 1, pivots[2].index));
    if (resistance === null || latest.close <= resistance) return null;
    return { patternBars, latest, pivots, level: resistance };
  }

  if (!(pivots[0].price > pivots[1].price && pivots[1].price > pivots[2].price)) return null;
  const support = lowestLow(patternBars.slice(pivots[0].index + 1, pivots[2].index));
  if (support === null || latest.close >= support) return null;
  return { patternBars, latest, pivots, level: support };
}

export function latestMeasuredMoveSetup(
  bars: EodBar[],
  direction: 'up' | 'down',
): {
  patternBars: EodBar[];
  latest: EodBar;
  firstLegPct: number;
  secondLegPct: number;
  legRatio: number;
  correctionLow?: number;
  correctionHigh?: number;
} | null {
  if (bars.length < 15) return null;
  const patternBars = bars.slice(-15);
  const latest = patternBars[patternBars.length - 1];
  const firstLeg = patternBars.slice(0, 5);
  const correction = patternBars.slice(5, 10);
  const secondLeg = patternBars.slice(10);
  const firstLegPct = movePct(firstLeg);
  const secondLegPct = movePct(secondLeg);
  const firstAbs = Math.abs(firstLegPct);
  const secondAbs = Math.abs(secondLegPct);
  if (firstAbs < 8 || secondAbs < 6) return null;
  const legRatio = secondAbs / firstAbs;
  if (legRatio < 0.65 || legRatio > 1.45) return null;

  if (direction === 'up') {
    const correctionLow = lowestLow(correction);
    if (firstLegPct <= 0 || secondLegPct <= 0 || correctionLow === null) return null;
    if (!hasUpTrend(secondLeg, 6) || latest.close <= secondLeg[secondLeg.length - 2].high) return null;
    return {
      patternBars,
      latest,
      firstLegPct: round(firstLegPct, 2),
      secondLegPct: round(secondLegPct, 2),
      legRatio: round(legRatio, 4),
      correctionLow,
    };
  }

  const correctionHigh = highestHigh(correction);
  if (firstLegPct >= 0 || secondLegPct >= 0 || correctionHigh === null) return null;
  if (!hasDownTrend(secondLeg, 6) || latest.close >= secondLeg[secondLeg.length - 2].low) return null;
  return {
    patternBars,
    latest,
    firstLegPct: round(firstLegPct, 2),
    secondLegPct: round(secondLegPct, 2),
    legRatio: round(legRatio, 4),
    correctionHigh,
  };
}

export function latestHeadShouldersSetup(
  bars: EodBar[],
  kind: 'top' | 'bottom',
): {
  leftShoulder: { index: number; date: string; price: number; kind: 'high' | 'low' };
  trough1?: { index: number; date: string; price: number; kind: 'high' | 'low' };
  head: { index: number; date: string; price: number; kind: 'high' | 'low' };
  trough2?: { index: number; date: string; price: number; kind: 'high' | 'low' };
  rightShoulder: { index: number; date: string; price: number; kind: 'high' | 'low' };
  neckline: number;
} | null {
  const shortMatch = evalHeadShouldersSetup(bars, kind, false);
  if (shortMatch) return shortMatch;
  if (bars.length >= MAJOR_BASE_MIN_BARS) {
    return evalHeadShouldersSetup(bars, kind, true);
  }
  return null;
}

function evalHeadShouldersSetup(
  bars: EodBar[],
  kind: 'top' | 'bottom',
  majorScale: boolean,
): {
  leftShoulder: { index: number; date: string; price: number; kind: 'high' | 'low' };
  trough1?: { index: number; date: string; price: number; kind: 'high' | 'low' };
  head: { index: number; date: string; price: number; kind: 'high' | 'low' };
  trough2?: { index: number; date: string; price: number; kind: 'high' | 'low' };
  rightShoulder: { index: number; date: string; price: number; kind: 'high' | 'low' };
  neckline: number;
} | null {
  if (bars.length < (majorScale ? MAJOR_BASE_MIN_BARS : 16)) return null;
  const patternBars = bars.slice(-(majorScale ? MAJOR_BASE_LOOKBACK_BARS : REVERSAL_LOOKBACK_BARS));
  const latest = patternBars[patternBars.length - 1];
  const pivotSource = patternBars.slice(0, -1);
  const pivots = majorScale
    ? findSwingPivots(pivotSource, { scales: MAJOR_PIVOT_SCALES, minMovePct: 4, atrPeriod: 14, atrMultiplier: 2 })
        .map(({ index, date, price, kind: pivotKind }) => ({ index, date, price, kind: pivotKind }))
    : findLocalPivots(pivotSource, 2);
  const pivotKind = kind === 'top' ? 'high' : 'low';
  const candidates = pivots.filter((pivot) => pivot.kind === pivotKind).slice(-3);
  if (candidates.length !== 3 || !pivotsHaveSpacing(candidates, majorScale ? 15 : 3)) return null;
  const [leftShoulder, head, rightShoulder] = candidates;
  if (majorScale) {
    const span = rightShoulder.index - leftShoulder.index;
    if (span < MAJOR_BASE_MIN_SPAN_BARS || span > MAJOR_BASE_MAX_SPAN_BARS) return null;
  }
  if (!pivotsComparable([leftShoulder, rightShoulder], 6)) return null;

  const time1 = head.index - leftShoulder.index;
  const time2 = rightShoulder.index - head.index;
  if (time1 > 0 && time2 > 0) {
    const symmetry = time1 / time2;
    if (symmetry < 0.35 || symmetry > 2.8) return null;
  }

  if (kind === 'top') {
    if (!(head.price > leftShoulder.price * 1.04 && head.price > rightShoulder.price * 1.04)) return null;
    const neck1Rel = indexOfLowestLow(patternBars.slice(leftShoulder.index + 1, head.index));
    const neck2Rel = indexOfLowestLow(patternBars.slice(head.index + 1, rightShoulder.index));
    const neck1Idx = leftShoulder.index + 1 + neck1Rel;
    const neck2Idx = head.index + 1 + neck2Rel;
    const neck1Bar = patternBars[neck1Idx];
    const neck2Bar = patternBars[neck2Idx];
    const trough1 = neck1Bar ? { index: neck1Idx, date: neck1Bar.date, price: neck1Bar.low, kind: 'low' as const } : undefined;
    const trough2 = neck2Bar ? { index: neck2Idx, date: neck2Bar.date, price: neck2Bar.low, kind: 'low' as const } : undefined;
    const slope = (trough1 && trough2) ? (linearSlope([{ x: trough1.index, y: trough1.price }, { x: trough2.index, y: trough2.price }]) ?? 0) : 0;
    const projectedNeckline = trough1 ? round(trough1.price + slope * (patternBars.length - 1 - trough1.index), 4) : 0;
    const avgNeckline = (trough1 && trough2) ? round((trough1.price + trough2.price) / 2, 4) : 0;
    const neckline = Number.isFinite(projectedNeckline) && projectedNeckline > 0 ? projectedNeckline : avgNeckline;
    const headHeight = head.price - (avgNeckline > 0 ? avgNeckline : neckline);
    if (headHeight <= 0 || Math.abs(leftShoulder.price - rightShoulder.price) / headHeight > 0.35) return null;
    if (neckline <= 0 || latest.close >= neckline) return null;
    return { leftShoulder, trough1, head, trough2, rightShoulder, neckline };
  }

  if (!(head.price < leftShoulder.price * 0.96 && head.price < rightShoulder.price * 0.96)) return null;
  const neck1Rel = indexOfHighestHigh(patternBars.slice(leftShoulder.index + 1, head.index));
  const neck2Rel = indexOfHighestHigh(patternBars.slice(head.index + 1, rightShoulder.index));
  const neck1Idx = leftShoulder.index + 1 + neck1Rel;
  const neck2Idx = head.index + 1 + neck2Rel;
  const neck1Bar = patternBars[neck1Idx];
  const neck2Bar = patternBars[neck2Idx];
  const trough1 = neck1Bar ? { index: neck1Idx, date: neck1Bar.date, price: neck1Bar.high, kind: 'high' as const } : undefined;
  const trough2 = neck2Bar ? { index: neck2Idx, date: neck2Bar.date, price: neck2Bar.high, kind: 'high' as const } : undefined;
  const slope = (trough1 && trough2) ? (linearSlope([{ x: trough1.index, y: trough1.price }, { x: trough2.index, y: trough2.price }]) ?? 0) : 0;
  const projectedNeckline = trough1 ? round(trough1.price + slope * (patternBars.length - 1 - trough1.index), 4) : 0;
  const avgNeckline = (trough1 && trough2) ? round((trough1.price + trough2.price) / 2, 4) : 0;
  const neckline = Number.isFinite(projectedNeckline) && projectedNeckline > 0 ? projectedNeckline : avgNeckline;
  const headDepth = (avgNeckline > 0 ? avgNeckline : neckline) - head.price;
  if (headDepth <= 0 || Math.abs(leftShoulder.price - rightShoulder.price) / headDepth > 0.35) return null;
  if (neckline <= 0 || latest.close <= neckline) return null;
  return { leftShoulder, trough1, head, trough2, rightShoulder, neckline };
}

export interface CupHandleSetup {
  patternBars: EodBar[];
  /** Bars between the right rim and the latest bar, so the drawing shows the handle that was tested. */
  handleBarCount: number;
  rimLevel: number;
  cupExtreme: number;
  handlePullbackPct: number;
}

export function latestCupHandleSetup(
  bars: EodBar[],
  kind: 'bullish' | 'bearish',
): CupHandleSetup | null {
  const shortMatch = evalCupHandleSetup(bars, kind, false);
  if (shortMatch) return shortMatch;
  if (bars.length >= MAJOR_BASE_MIN_BARS) {
    const majorMatch = evalCupHandleSetup(bars, kind, true);
    if (majorMatch) return majorMatch;
  }
  return findCupHandleOfAnyLength(bars, kind, true);
}

/**
 * SCN-3 (N-21): the two fixed windows above only see a cup that happens to start on their
 * first bar. This tries every start, and the longest cup wins. Because many starts are tried,
 * the shape is held to more: at least 30 bars, 10% deep, its extreme in the middle half, and
 * no close beyond the rims. Like every cup it also has to be round (`isRoundedCup`). Mirrored in Rust `find_cup_handle_of_any_length`.
 */
export function findCupHandleOfAnyLength(
  bars: EodBar[],
  kind: 'bullish' | 'bearish',
  requireBreakout: boolean,
): CupHandleSetup | null {
  const count = bars.length;
  const latest = bars[count - 1];
  const bullish = kind === 'bullish';
  const maxWindow = Math.min(MAJOR_BASE_LOOKBACK_BARS, count);
  let best: CupHandleSetup | null = null;
  let handleLen = 0;
  let cupEnd = 0;
  let handleHigh = 0;
  let handleLow = 0;
  let handleBrokeOut = false;
  let cursor = 0;
  let extreme = 0;
  let extremeIndex = 0;
  let outermostClose = 0;

  for (let window = CUP_RANGE_MIN_BARS + 5; window <= maxWindow; window += 1) {
    const nextHandleLen = window <= CUP_HANDLE_LOOKBACK_BARS
      ? 4
      : Math.max(10, Math.min(30, Math.floor(window * 0.08)));
    if (nextHandleLen !== handleLen) {
      handleLen = nextHandleLen;
      cupEnd = count - 1 - handleLen;
      const handleBars = bars.slice(cupEnd, count - 1);
      handleHigh = highestHigh(handleBars) ?? 0;
      handleLow = lowestLow(handleBars) ?? 0;
      handleBrokeOut = bullish ? latest.close > handleHigh : latest.close < handleLow;
      cursor = cupEnd;
      extreme = bullish ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
      extremeIndex = cupEnd;
      outermostClose = bullish ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
    }
    if (requireBreakout && !handleBrokeOut) continue;

    const start = count - window;
    while (cursor > start) {
      cursor -= 1;
      const bar = bars[cursor];
      if (bullish ? bar.low <= extreme : bar.high >= extreme) {
        extreme = bullish ? bar.low : bar.high;
        extremeIndex = cursor;
      }
      outermostClose = bullish ? Math.max(outermostClose, bar.close) : Math.min(outermostClose, bar.close);
    }

    const cupLen = cupEnd - start;
    if (cupLen < CUP_RANGE_MIN_BARS) continue;
    const left = bars[start];
    const right = bars[cupEnd - 1];
    const rimLevel = round((left.close + right.close) / 2, 4);
    if (rimLevel <= 0 || Math.abs(left.close - right.close) / rimLevel > 0.08) continue;
    const depth = bullish ? rimLevel - extreme : extreme - rimLevel;
    if (depth <= 0 || (depth / rimLevel) * 100 < CUP_RANGE_MIN_DEPTH_PCT) continue;
    const position = (extremeIndex - start) / cupLen;
    if (position < 0.25 || position > 0.75) continue;
    if (bullish ? outermostClose > rimLevel * 1.04 : outermostClose < rimLevel * 0.96) continue;
    if (bullish ? handleLow < right.close - depth * 0.45 : handleHigh > right.close + depth * 0.45) continue;
    const beyondRim = bullish ? latest.close > rimLevel : latest.close < rimLevel;
    const beyondExtreme = bullish ? latest.close < extreme : latest.close > extreme;
    if (requireBreakout ? !beyondRim : beyondRim || beyondExtreme) continue;
    if (!isRoundedCup(bars.slice(start, cupEnd), rimLevel, extreme, kind)) continue;
    best = {
      patternBars: bars.slice(start),
      handleBarCount: handleLen,
      rimLevel,
      cupExtreme: extreme,
      handlePullbackPct: round(
        ((bullish ? right.close - handleLow : handleHigh - right.close) / right.close) * 100,
        2,
      ),
    };
  }
  return best;
}

/**
 * SCN-3, Windows check 12: whether the bars from rim to rim form one round cup, and not a V, a
 * spike or two dips. Every cup path uses it, also the developing one. Mirrored in Rust
 * `is_rounded_cup`.
 */
export function isRoundedCup(
  cupBars: EodBar[],
  rimLevel: number,
  cupExtreme: number,
  kind: 'bullish' | 'bearish',
): boolean {
  const count = cupBars.length;
  const depth = kind === 'bullish' ? rimLevel - cupExtreme : cupExtreme - rimLevel;
  if (count === 0 || depth <= 0) return false;
  const middleStart = Math.ceil(count / 5);
  const middleEnd = Math.floor((count * 4) / 5);
  let deepCloses = 0;
  for (let index = 0; index < count; index += 1) {
    const { close } = cupBars[index];
    const fromRim = kind === 'bullish' ? rimLevel - close : close - rimLevel;
    if (index >= middleStart && index < middleEnd && fromRim <= depth * CUP_MID_RETURN_DEPTH_SHARE) return false;
    if (fromRim >= depth * 0.5) deepCloses += 1;
  }
  return deepCloses * 100 >= count * CUP_MIN_DEEP_CLOSES_PCT;
}

function evalCupHandleSetup(
  bars: EodBar[],
  kind: 'bullish' | 'bearish',
  majorScale: boolean,
): CupHandleSetup | null {
  if (bars.length < (majorScale ? MAJOR_BASE_MIN_BARS : 18)) return null;
  const patternBars = bars.slice(-(majorScale ? MAJOR_BASE_LOOKBACK_BARS : CUP_HANDLE_LOOKBACK_BARS));
  const latest = patternBars[patternBars.length - 1];
  const handleLen = majorScale
    ? Math.max(10, Math.min(30, Math.floor(patternBars.length * 0.08)))
    : 4;
  const cupBars = patternBars.slice(0, -handleLen - 1);
  const handleBars = patternBars.slice(-handleLen - 1, -1);
  if (cupBars.length < (majorScale ? MAJOR_BASE_MIN_SPAN_BARS : 12) || handleBars.length < 3) return null;

  const left = cupBars[0];
  const right = cupBars[cupBars.length - 1];
  if (kind === 'bullish') {
    const cupLow = lowestLow(cupBars);
    const handleLow = lowestLow(handleBars);
    const handleHigh = highestHigh(handleBars);
    if (cupLow === null || handleLow === null || handleHigh === null) return null;
    const rimLevel = round((left.close + right.close) / 2, 4);
    const cupDepth = rimLevel - cupLow;
    if (cupDepth <= 0 || Math.abs(left.close - right.close) / rimLevel > 0.08) return null;
    if (majorScale && (cupDepth / rimLevel) * 100 < 10) return null;
    if (handleLow < right.close - cupDepth * 0.45) return null;
    if (!isRoundedCup(cupBars, rimLevel, cupLow, kind)) return null;
    if (latest.close <= handleHigh || latest.close <= rimLevel) return null;
    return {
      patternBars,
      handleBarCount: handleLen,
      rimLevel,
      cupExtreme: cupLow,
      handlePullbackPct: round(((right.close - handleLow) / right.close) * 100, 2),
    };
  }

  const cupHigh = highestHigh(cupBars);
  const handleHigh = highestHigh(handleBars);
  const handleLow = lowestLow(handleBars);
  if (cupHigh === null || handleHigh === null || handleLow === null) return null;
  const rimLevel = round((left.close + right.close) / 2, 4);
  const cupHeight = cupHigh - rimLevel;
  if (cupHeight <= 0 || Math.abs(left.close - right.close) / rimLevel > 0.08) return null;
  if (majorScale && (cupHeight / rimLevel) * 100 < 10) return null;
  if (handleHigh > right.close + cupHeight * 0.45) return null;
  if (!isRoundedCup(cupBars, rimLevel, cupHigh, kind)) return null;
  if (latest.close >= handleLow || latest.close >= rimLevel) return null;
  return {
    patternBars,
    handleBarCount: handleLen,
    rimLevel,
    cupExtreme: cupHigh,
    handlePullbackPct: round(((handleHigh - right.close) / right.close) * 100, 2),
  };
}

export function latestRoundingSetup(
  bars: EodBar[],
  kind: 'bottom' | 'top',
): {
  patternBars: EodBar[];
  rimLevel: number;
  extreme: number;
} | null {
  if (bars.length < 18) return null;
  const patternBars = bars.slice(-24);
  const latest = patternBars[patternBars.length - 1];
  const left = patternBars.slice(0, 6);
  const middle = patternBars.slice(6, -6);
  const right = patternBars.slice(-6, -1);
  if (left.length < 4 || middle.length < 6 || right.length < 4) return null;
  const leftAvg = averageClose(left);
  const rightAvg = averageClose(right);
  if (leftAvg <= 0 || rightAvg <= 0 || Math.abs(leftAvg - rightAvg) / ((leftAvg + rightAvg) / 2) > 0.12) return null;

  if (kind === 'bottom') {
    const bowlLow = lowestLow(middle);
    if (bowlLow === null) return null;
    const rimLevel = round((leftAvg + rightAvg) / 2, 4);
    if ((rimLevel - bowlLow) / rimLevel < 0.12) return null;
    const middleAvg = averageClose(middle);
    const middleHigh = highestHigh(middle);
    const rightHigh = highestHigh(right);
    if (middleAvg >= Math.min(leftAvg, rightAvg) * 0.95) return null;
    if (middleHigh === null || rightHigh === null || middleHigh > rimLevel * 1.04 || rightHigh > rimLevel * 1.08) return null;
    if (latest.close <= rimLevel || latest.close <= right[right.length - 1].close) return null;
    if (latest.close <= rimLevel) return null;
    return { patternBars, rimLevel, extreme: bowlLow };
  }

  const archHigh = highestHigh(middle);
  if (archHigh === null) return null;
  const rimLevel = round((leftAvg + rightAvg) / 2, 4);
  if ((archHigh - rimLevel) / rimLevel < 0.12) return null;
  const middleAvgTop = averageClose(middle);
  const middleLow = lowestLow(middle);
  const rightLow = lowestLow(right);
  if (middleAvgTop <= Math.max(leftAvg, rightAvg) * 1.05) return null;
  if (middleLow === null || rightLow === null || middleLow < rimLevel * 0.96 || rightLow < rimLevel * 0.92) return null;
  if (latest.close >= rimLevel || latest.close >= right[right.length - 1].close) return null;
  if (latest.close >= rimLevel) return null;
  return { patternBars, rimLevel, extreme: archHigh };
}

export function latestAdamEveSetup(
  bars: EodBar[],
  kind: 'bottom' | 'top',
): {
  adam: ChartPatternPivot;
  eve: ChartPatternPivot;
  neckline: number;
} | null {
  if (bars.length < 16) return null;
  const patternBars = bars.slice(-REVERSAL_LOOKBACK_BARS);
  const latest = patternBars[patternBars.length - 1];
  const pivotSource = patternBars.slice(0, -1);
  const pivotKind = kind === 'bottom' ? 'low' : 'high';
  const pivots = findLocalPivots(pivotSource, 2)
    .filter((pivot) => pivot.kind === pivotKind)
    .slice(-2);
  if (pivots.length !== 2 || !pivotsHaveSpacing(pivots, 4)) return null;
  const [adam, eve] = pivots;
  if (!pricesComparable([adam.price, eve.price], 8)) return null;
  if (!isSharpPivot(patternBars, adam, kind) || !isRoundedPivot(patternBars, eve, kind)) return null;

  if (kind === 'bottom') {
    const neckline = highestHigh(patternBars.slice(adam.index + 1, eve.index));
    if (neckline === null || latest.close <= neckline) return null;
    return { adam, eve, neckline };
  }

  const neckline = lowestLow(patternBars.slice(adam.index + 1, eve.index));
  if (neckline === null || latest.close >= neckline) return null;
  return { adam, eve, neckline };
}

export function latestScallopHandleSetup(
  bars: EodBar[],
): {
  patternBars: EodBar[];
  scallopLow: number;
  rightRim: number;
  breakoutLevel: number;
  advancePct: number;
  handlePullbackPct: number;
} | null {
  if (bars.length < 18) return null;
  const patternBars = bars.slice(-24);
  const latest = patternBars[patternBars.length - 1];
  const baseBars = patternBars.slice(0, -5);
  const handleBars = patternBars.slice(-5, -1);
  if (baseBars.length < 12 || handleBars.length < 3) return null;
  const left = baseBars[0];
  const right = baseBars[baseBars.length - 1];
  const lowIndex = indexOfLowestLow(baseBars);
  const scallopLow = baseBars[lowIndex].low;
  if (lowIndex < 2 || lowIndex > baseBars.length - 4) return null;
  if (left.close <= 0 || right.close < left.close * 1.08) return null;
  if (scallopLow > left.close * 0.92) return null;
  const handleLow = lowestLow(handleBars);
  const handleHigh = highestHigh(handleBars);
  if (handleLow === null || handleHigh === null) return null;
  const scallopDepth = right.close - scallopLow;
  if (scallopDepth <= 0 || handleLow < right.close - scallopDepth * 0.45) return null;
  if (latest.close <= handleHigh || latest.close <= right.high) return null;
  return {
    patternBars,
    scallopLow,
    rightRim: right.close,
    breakoutLevel: handleHigh,
    advancePct: round(((right.close / scallopLow) - 1) * 100, 2),
    handlePullbackPct: round(((right.close - handleLow) / right.close) * 100, 2),
  };
}

export function latestComplexHeadShouldersSetup(
  bars: EodBar[],
  kind: 'top' | 'bottom',
): {
  direction: NonNullable<ScannerResult['direction']>;
  pivots: ChartPatternPivot[];
  head: ChartPatternPivot;
  neckline: number;
} | null {
  if (bars.length < 22) return null;
  const patternBars = bars.slice(-REVERSAL_LOOKBACK_BARS);
  const latest = patternBars[patternBars.length - 1];
  const pivotSource = patternBars.slice(0, -1);
  const pivotKind = kind === 'top' ? 'high' : 'low';
  const pivots = findLocalPivots(pivotSource, 2)
    .filter((pivot) => pivot.kind === pivotKind)
    .slice(-5);
  if (pivots.length !== 5 || !pivotsHaveSpacing(pivots, 2)) return null;

  const head = kind === 'top'
    ? pivots.reduce((highest, pivot) => (pivot.price > highest.price ? pivot : highest), pivots[0])
    : pivots.reduce((lowest, pivot) => (pivot.price < lowest.price ? pivot : lowest), pivots[0]);
  const headPosition = pivots.indexOf(head);
  if (headPosition === 0 || headPosition === pivots.length - 1) return null;
  const shoulders = pivots.filter((pivot) => pivot !== head);
  if (!pricesComparable(shoulders.map((pivot) => pivot.price), 8)) return null;

  if (kind === 'top') {
    const shoulderHigh = Math.max(...shoulders.map((pivot) => pivot.price));
    if (head.price <= shoulderHigh * 1.04) return null;
    const neckline = lowestLow(patternBars.slice(pivots[0].index + 1, pivots[pivots.length - 1].index));
    if (neckline === null || latest.close >= neckline) return null;
    return { direction: 'bearish', pivots, head, neckline };
  }

  const shoulderLow = Math.min(...shoulders.map((pivot) => pivot.price));
  if (head.price >= shoulderLow * 0.96) return null;
  const neckline = highestHigh(patternBars.slice(pivots[0].index + 1, pivots[pivots.length - 1].index));
  if (neckline === null || latest.close <= neckline) return null;
  return { direction: 'bullish', pivots, head, neckline };
}

/** One pullback: from a high to a later low. Its box runs to the next pullback's high. */
export interface VcpStage {
  startDate: string;
  endDate: string;
  highIndex: number;
  high: number;
  low: number;
  lowDate: string;
  lowIndex: number;
  depthPct: number;
}

export interface VcpSetup {
  patternBars: EodBar[];
  latest: EodBar;
  pivotLevel: number;
  finalLow: number;
  stages: [VcpStage, VcpStage, VcpStage];
  volumeContractionRatio: number;
}

export function latestVcpSetup(
  bars: EodBar[],
  requireBreakout = true,
): VcpSetup | null {
  if (bars.length < 35) return null;
  const latest = bars[bars.length - 1];
  if (requireBreakout) {
    // Every base holds at least the 24 bars before the latest one, so its pivot is no lower.
    const recentHigh = highestHigh(bars.slice(-1 - VCP_MIN_BASE_BARS, -1));
    if (recentHigh === null || latest.close <= recentHigh || latest.close <= latest.open) return null;
  }
  // SCN-3 (N-21): every base length in the range is tried, so the history that is loaded does
  // not decide the answer. The highest pivot wins, because that is the level price has to
  // clear. With the same pivot, the base whose pullbacks shrink the most wins, because a base
  // cut at the wrong bar splits a pullback in two. Mirrored in Rust `latest_vcp_setup`.
  let best: VcpSetup | null = null;
  let bestContraction = Number.POSITIVE_INFINITY;
  for (let baseLen = Math.min(VCP_MAX_BASE_BARS, bars.length - 11); baseLen >= VCP_MIN_BASE_BARS; baseLen -= 1) {
    const setup = evalVcpBase(bars, baseLen, requireBreakout);
    if (!setup) continue;
    const [first, second, third] = setup.stages;
    const contraction = second.depthPct / first.depthPct + third.depthPct / second.depthPct;
    const higherPivot = best === null || setup.pivotLevel > best.pivotLevel;
    if (higherPivot || (setup.pivotLevel === best!.pivotLevel && contraction < bestContraction)) {
      best = setup;
      bestContraction = contraction;
    }
  }
  return best;
}

/** The deepest fall, in percent, from a high to a later low, at or after `from`. */
function deepestPullback(bars: EodBar[], from: number): VcpStage | null {
  let peak = from;
  let highIndex = -1;
  let lowIndex = -1;
  let deepest = 0;
  for (let index = from + 1; index < bars.length; index += 1) {
    const fall = (bars[peak].high - bars[index].low) / bars[peak].high;
    if (fall > deepest) {
      deepest = fall;
      highIndex = peak;
      lowIndex = index;
    }
    if (bars[index].high > bars[peak].high) peak = index;
  }
  if (lowIndex < 0) return null;
  return {
    startDate: bars[highIndex].date,
    endDate: bars[bars.length - 1].date,
    highIndex,
    high: bars[highIndex].high,
    low: bars[lowIndex].low,
    lowDate: bars[lowIndex].date,
    lowIndex,
    depthPct: round(deepest * 100, 2),
  };
}

function evalVcpBase(bars: EodBar[], baseLen: number, requireBreakout: boolean): VcpSetup | null {
  const latest = bars[bars.length - 1];
  const baseStart = bars.length - 1 - baseLen;
  const priorBars = bars.slice(Math.max(0, baseStart - 25), baseStart + 1);
  if (!hasUpTrend(priorBars, 10)) return null;

  const baseBars = bars.slice(baseStart, bars.length - 1);
  const pivotLevel = highestHigh(baseBars);
  if (pivotLevel === null || pivotLevel <= 0) return null;
  if (countTouches(baseBars, 'high', pivotLevel, 3) < 2) return null;

  // SCN-3, Windows check 12: a pullback is a fall from a high to a later low, so a rally never
  // counts. The first is the deepest fall of the base, the second the deepest after the first
  // low, the third the deepest after the second low.
  const s1 = deepestPullback(baseBars, 0);
  const s2 = s1 && deepestPullback(baseBars, s1.lowIndex);
  const s3 = s2 && deepestPullback(baseBars, s2.lowIndex);
  if (!s1 || !s2 || !s3) return null;
  // The base starts on the first high, near the pivot, and the first low is its floor.
  if (s1.highIndex !== 0 || (pivotLevel - s1.high) / pivotLevel > VCP_MAX_FIRST_HIGH_GAP) return null;
  if (baseBars.some((bar) => bar.low < s1.low)) return null;
  // Swings, not one-day dips: the highs are apart, and price first wins back half of the fall.
  if (
    s2.highIndex < VCP_MIN_BARS_BETWEEN_HIGHS ||
    s3.highIndex - s2.highIndex < VCP_MIN_BARS_BETWEEN_HIGHS ||
    baseBars.length - s3.highIndex < VCP_MIN_BARS_BETWEEN_HIGHS ||
    s2.high - s1.low < (s1.high - s1.low) * 0.5
  ) {
    return null;
  }
  s1.endDate = s2.startDate;
  s2.endDate = s3.startDate;

  if (s1.depthPct < 8) return null;
  if (s2.depthPct >= s1.depthPct * 0.85) return null;
  if (s3.depthPct >= s2.depthPct * 0.85) return null;
  if (s3.depthPct > 8) return null;
  if ((pivotLevel - s3.high) / pivotLevel > 0.04) return null;

  const third = Math.floor(baseBars.length / 3);
  const vol1 = averageVolume(baseBars.slice(0, third), third, false) ?? 0;
  const vol3 = averageVolume(baseBars.slice(third * 2), baseBars.length - third * 2, false) ?? 0;
  let volumeContractionRatio = 1;
  if (vol1 > 0 && vol3 > 0) {
    volumeContractionRatio = round(vol3 / vol1, 2);
    if (vol3 > vol1 * 0.9) return null;
  }

  if (requireBreakout) {
    if (latest.close <= pivotLevel || latest.close <= latest.open) return null;
  } else if (latest.close > pivotLevel || latest.close < s3.low) {
    return null;
  }

  return {
    patternBars: bars.slice(baseStart),
    latest,
    pivotLevel: round(pivotLevel, 4),
    finalLow: round(s3.low, 4),
    stages: [s1, s2, s3],
    volumeContractionRatio,
  };
}

export interface BaseOnBaseSetup {
  patternBars: EodBar[];
  latest: EodBar;
  base1StartDate: string;
  base1EndDate: string;
  base1High: number;
  base1Low: number;
  base2StartDate: string;
  base2EndDate: string;
  base2High: number;
  base2Low: number;
  advancePct: number;
}

export function latestBaseOnBaseSetup(
  bars: EodBar[],
  requireBreakout = true,
): BaseOnBaseSetup | null {
  if (bars.length < 45) return null;
  // SCN-3 (N-21): the longest first base first. Mirrored in Rust `latest_base_on_base_setup`.
  const maxBase1Len = Math.min(BASE_ON_BASE_MAX_FIRST_BARS, bars.length - 25);
  for (let base1Len = maxBase1Len; base1Len >= Math.min(maxBase1Len, BASE_ON_BASE_MIN_FIRST_BARS); base1Len -= 1) {
    const setup = evalBaseOnBase(bars, base1Len, requireBreakout);
    if (setup) return setup;
  }
  return null;
}

function evalBaseOnBase(bars: EodBar[], base1Len: number, requireBreakout: boolean): BaseOnBaseSetup | null {
  const latest = bars[bars.length - 1];
  const base2Len = 14;
  const advanceLen = 10;
  const windowBars = bars.slice(-(base1Len + advanceLen + base2Len + 1));
  const preBreakout = windowBars.slice(0, -1);

  const base1Bars = preBreakout.slice(0, base1Len);
  const base2Bars = preBreakout.slice(preBreakout.length - base2Len);
  const base1High = highestHigh(base1Bars);
  const base1Low = lowestLow(base1Bars);
  const base2High = highestHigh(base2Bars);
  const base2Low = lowestLow(base2Bars);
  if (
    base1High === null ||
    base1Low === null ||
    base2High === null ||
    base2Low === null ||
    base1High <= 0 ||
    base2High <= 0
  ) {
    return null;
  }
  if (!isRangeBound(base1Bars, 18) || !isRangeBound(base2Bars, 14)) return null;
  if (base2Low < base1High * 0.97) return null;

  const mid1 = (base1High + base1Low) / 2;
  const mid2 = (base2High + base2Low) / 2;
  if (mid1 <= 0) return null;
  const advancePct = round(((mid2 / mid1) - 1) * 100, 2);
  if (advancePct < 8) return null;

  if (requireBreakout) {
    if (latest.close <= base2High || latest.close <= latest.open) return null;
  } else if (latest.close > base2High || latest.close < base2Low) {
    return null;
  }

  return {
    patternBars: windowBars,
    latest,
    base1StartDate: base1Bars[0].date,
    base1EndDate: base1Bars[base1Bars.length - 1].date,
    base1High: round(base1High, 4),
    base1Low: round(base1Low, 4),
    base2StartDate: base2Bars[0].date,
    base2EndDate: base2Bars[base2Bars.length - 1].date,
    base2High: round(base2High, 4),
    base2Low: round(base2Low, 4),
    advancePct,
  };
}

export interface BreakoutRetestSetup {
  patternBars: EodBar[];
  latest: EodBar;
  baseStartDate: string;
  baseEndDate: string;
  resistance: number;
  baseLow: number;
  breakoutDate: string;
  breakoutPrice: number;
  breakoutIndex: number;
  retestDate: string;
  retestLow: number;
  retestIndex: number;
  triggerHigh: number;
}

export function latestBreakoutRetestSetup(
  bars: EodBar[],
  requireBreakout = true,
): BreakoutRetestSetup | null {
  if (bars.length < 30) return null;
  const windowBars = bars.slice(-Math.min(50, bars.length));
  const n = windowBars.length;
  const latest = windowBars[n - 1];
  const previous = windowBars[n - 2];

  for (let bIdx = n - 3; bIdx >= n - 10; bIdx -= 1) {
    if (bIdx < 16) break;
    const baseStart = Math.max(0, bIdx - 22);
    const baseBars = windowBars.slice(baseStart, bIdx);
    if (baseBars.length < 14) continue;
    if (!isRangeBound(baseBars, 20)) continue;
    const resistance = highestHigh(baseBars);
    const baseLow = lowestLow(baseBars);
    if (resistance === null || baseLow === null || resistance <= 0) continue;
    if (countTouches(baseBars, 'high', resistance, 2.5) < 2) continue;

    const breakoutBar = windowBars[bIdx];
    const preBreakoutBar = windowBars[bIdx - 1];
    if (preBreakoutBar.close > resistance || breakoutBar.close <= resistance * 1.005) continue;

    const postBars = windowBars.slice(bIdx + 1, requireBreakout ? n - 1 : n);
    if (postBars.length < 1) continue;
    if (postBars.some((b) => b.close < resistance * 0.97)) continue;

    let retestRel = -1;
    let minLow = Number.POSITIVE_INFINITY;
    for (let i = 0; i < postBars.length; i += 1) {
      const b = postBars[i];
      if (b.low <= resistance * 1.02 && b.low < minLow) {
        minLow = b.low;
        retestRel = i;
      }
    }
    if (retestRel < 0) continue;

    const retestBar = postBars[retestRel];
    const triggerHigh = highestHigh(windowBars.slice(bIdx, n - 1)) ?? breakoutBar.high;

    if (requireBreakout) {
      if (latest.close <= latest.open) continue;
      if (latest.close <= resistance * 1.005) continue;
      if (latest.close <= previous.high) continue;
    } else {
      if (latest.low > resistance * 1.02 || latest.close < resistance * 0.98) continue;
      if (latest.close > triggerHigh) continue;
    }

    return {
      patternBars: windowBars.slice(baseStart),
      latest,
      baseStartDate: baseBars[0].date,
      baseEndDate: baseBars[baseBars.length - 1].date,
      resistance: round(resistance, 4),
      baseLow: round(baseLow, 4),
      breakoutDate: breakoutBar.date,
      breakoutPrice: round(breakoutBar.close, 4),
      breakoutIndex: bIdx - baseStart,
      retestDate: retestBar.date,
      retestLow: round(retestBar.low, 4),
      retestIndex: bIdx + 1 + retestRel - baseStart,
      triggerHigh: round(triggerHigh, 4),
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// ACP-07 Batch 1: Flat Base, Tight Consolidation, Failed Breakout / Breakdown
// Every rule reads only bars up to the latest bar; confirmation is on the latest bar.
// ---------------------------------------------------------------------------

function barTrueRange(bar: EodBar, previousClose: number): number {
  return Math.max(
    bar.high - bar.low,
    Math.abs(bar.high - previousClose),
    Math.abs(bar.low - previousClose),
  );
}

/** Mean true range of `bars[start..end)`; `start` must be >= 1 so a prior close exists. */
function meanTrueRange(bars: EodBar[], start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    sum += barTrueRange(bars[i], bars[i - 1].close);
  }
  return sum / (end - start);
}

export interface FlatBaseSetup {
  patternBars: EodBar[];
  latest: EodBar;
  baseStartDate: string;
  baseEndDate: string;
  baseHigh: number;
  baseLow: number;
  depthPct: number;
  baseBarCount: number;
  priorAdvancePct: number;
}

export function latestFlatBaseSetup(
  bars: EodBar[],
  requireBreakout = true,
): FlatBaseSetup | null {
  if (bars.length < 46) return null;
  const n = bars.length;
  const latest = bars[n - 1];
  const maxLen = Math.min(65, n - 21);

  for (let baseLen = maxLen; baseLen >= 25; baseLen -= 1) {
    const baseStart = n - 1 - baseLen;
    const trendStartClose = bars[baseStart - 20].close;
    if (trendStartClose <= 0) continue;
    const priorAdvance = (bars[baseStart].close / trendStartClose - 1) * 100;
    if (priorAdvance < 15) continue;

    const baseBars = bars.slice(baseStart, n - 1);
    const baseHigh = highestHigh(baseBars);
    const baseLow = lowestLow(baseBars);
    if (baseHigh === null || baseLow === null || baseLow <= 0 || baseHigh <= baseLow) continue;
    const depth = ((baseHigh - baseLow) / baseHigh) * 100;
    if (depth > 15) continue;

    const third = Math.floor(baseLen / 3);
    const firstMean = averageClose(baseBars.slice(0, third));
    const lastMean = averageClose(baseBars.slice(baseLen - third));
    if (firstMean <= 0 || Math.abs(lastMean / firstMean - 1) * 100 > 5) continue;
    if (countTouches(baseBars, 'high', baseHigh, 2.5) < 2) continue;

    if (requireBreakout) {
      if (latest.close <= baseHigh || latest.close <= latest.open) continue;
    } else if (latest.close > baseHigh || latest.close < baseLow) {
      continue;
    }

    return {
      patternBars: bars.slice(baseStart),
      latest,
      baseStartDate: baseBars[0].date,
      baseEndDate: baseBars[baseBars.length - 1].date,
      baseHigh: round(baseHigh, 4),
      baseLow: round(baseLow, 4),
      depthPct: round(depth, 2),
      baseBarCount: baseLen,
      priorAdvancePct: round(priorAdvance, 2),
    };
  }

  return null;
}

export interface TightConsolidationSetup {
  patternBars: EodBar[];
  latest: EodBar;
  startDate: string;
  endDate: string;
  rangeHigh: number;
  rangeLow: number;
  widthPct: number;
  barCount: number;
  contractionRatio: number;
  priorAtr: number;
}

export function latestTightConsolidationSetup(
  bars: EodBar[],
  requireBreakout = true,
): TightConsolidationSetup | null {
  if (bars.length < 30) return null;
  const n = bars.length;
  const latest = bars[n - 1];
  const maxLen = Math.min(20, n - 22);
  // The tightest qualifying window wins; on equal width the longer window is kept.
  let best: TightConsolidationSetup | null = null;
  let bestWidth = Number.POSITIVE_INFINITY;

  for (let len = maxLen; len >= 8; len -= 1) {
    const start = n - 1 - len;
    const end = n - 1;
    const trendStartClose = bars[start - 21].close;
    if (trendStartClose <= 0) continue;
    if ((bars[start - 1].close / trendStartClose - 1) * 100 < 5) continue;

    const windowBars = bars.slice(start, end);
    const rangeHigh = highestHigh(windowBars);
    const rangeLow = lowestLow(windowBars);
    if (rangeHigh === null || rangeLow === null || rangeLow <= 0 || rangeHigh <= rangeLow) continue;
    const width = ((rangeHigh - rangeLow) / rangeHigh) * 100;
    if (width > 8) continue;

    let maxClose = windowBars[0].close;
    let minClose = windowBars[0].close;
    for (const bar of windowBars) {
      if (bar.close > maxClose) maxClose = bar.close;
      if (bar.close < minClose) minClose = bar.close;
    }
    if (maxClose <= 0 || ((maxClose - minClose) / maxClose) * 100 > 5) continue;

    const half = Math.floor(len / 2);
    const firstHalfTr = meanTrueRange(bars, start, start + half);
    const secondHalfTr = meanTrueRange(bars, end - half, end);
    if (firstHalfTr <= 0 || secondHalfTr > firstHalfTr * 0.75) continue;

    const windowTr = meanTrueRange(bars, start, end);
    const priorTr = meanTrueRange(bars, start - 20, start);
    if (priorTr <= 0 || windowTr > priorTr * 0.7) continue;

    if (requireBreakout) {
      if (latest.close <= rangeHigh || latest.close <= latest.open) continue;
    } else if (latest.close > rangeHigh || latest.close < rangeLow || latest.close < rangeHigh * 0.97) {
      continue;
    }
    if (width >= bestWidth) continue;

    bestWidth = width;
    best = {
      patternBars: bars.slice(start),
      latest,
      startDate: windowBars[0].date,
      endDate: windowBars[windowBars.length - 1].date,
      rangeHigh: round(rangeHigh, 4),
      rangeLow: round(rangeLow, 4),
      widthPct: round(width, 2),
      barCount: len,
      contractionRatio: round(windowTr / priorTr, 4),
      priorAtr: round(priorTr, 4),
    };
  }

  return best;
}

export interface FailedBreakSetup {
  patternBars: EodBar[];
  latest: EodBar;
  side: 'breakout' | 'breakdown';
  rangeStartDate: string;
  rangeEndDate: string;
  rangeHigh: number;
  rangeLow: number;
  /** Broken level: range resistance for a failed breakout, range support for a failed breakdown. */
  level: number;
  breakDate: string;
  breakPrice: number;
  breakIndex: number;
  trapDate: string;
  trapExtreme: number;
  trapIndex: number;
  barsToFailure: number;
}

/**
 * Failed Breakout (bull trap) / Failed Breakdown (bear trap).
 * `requireFailure = false` returns the developing form: the break is live but stalling at the level.
 */
export function latestFailedBreakSetup(
  bars: EodBar[],
  side: 'breakout' | 'breakdown',
  requireFailure = true,
): FailedBreakSetup | null {
  if (bars.length < 25) return null;
  const windowBars = bars.slice(-Math.min(30, bars.length));
  const n = windowBars.length;
  const latest = windowBars[n - 1];
  const up = side === 'breakout';

  for (let bIdx = n - 2; bIdx >= n - 6; bIdx -= 1) {
    if (bIdx < 16) break;
    const rangeStart = Math.max(0, bIdx - 20);
    const rangeBars = windowBars.slice(rangeStart, bIdx);
    if (rangeBars.length < 15) continue;
    if (!isRangeBound(rangeBars, 20)) continue;
    const rangeHigh = highestHigh(rangeBars);
    const rangeLow = lowestLow(rangeBars);
    if (rangeHigh === null || rangeLow === null || rangeLow <= 0 || rangeHigh <= rangeLow) continue;
    const level = up ? rangeHigh : rangeLow;
    if (countTouches(rangeBars, up ? 'high' : 'low', level, 2.5) < 2) continue;

    const breakBar = windowBars[bIdx];
    const preBreakBar = windowBars[bIdx - 1];
    if (up) {
      if (preBreakBar.close > level || breakBar.close <= level * 1.005) continue;
    } else if (preBreakBar.close < level || breakBar.close >= level * 0.995) {
      continue;
    }

    const betweenBars = windowBars.slice(bIdx + 1, n - 1);
    if (up ? betweenBars.some((b) => b.close < level * 0.99) : betweenBars.some((b) => b.close > level * 1.01)) {
      continue;
    }

    const mid = (latest.high + latest.low) / 2;
    if (requireFailure) {
      if (up) {
        if (latest.close >= level * 0.99 || latest.close >= latest.open) continue;
        if (latest.close > mid || latest.close <= rangeLow) continue;
      } else {
        if (latest.close <= level * 1.01 || latest.close <= latest.open) continue;
        if (latest.close < mid || latest.close >= rangeHigh) continue;
      }
    } else if (up) {
      if (latest.close < level || latest.close > level * 1.01) continue;
    } else if (latest.close > level || latest.close < level * 0.99) {
      continue;
    }

    let trapIdx = bIdx;
    for (let i = bIdx + 1; i < n; i += 1) {
      if (up ? windowBars[i].high > windowBars[trapIdx].high : windowBars[i].low < windowBars[trapIdx].low) {
        trapIdx = i;
      }
    }
    const trapBar = windowBars[trapIdx];

    return {
      patternBars: windowBars.slice(rangeStart),
      latest,
      side,
      rangeStartDate: rangeBars[0].date,
      rangeEndDate: rangeBars[rangeBars.length - 1].date,
      rangeHigh: round(rangeHigh, 4),
      rangeLow: round(rangeLow, 4),
      level: round(level, 4),
      breakDate: breakBar.date,
      breakPrice: round(breakBar.close, 4),
      breakIndex: bIdx - rangeStart,
      trapDate: trapBar.date,
      trapExtreme: round(up ? trapBar.high : trapBar.low, 4),
      trapIndex: trapIdx - rangeStart,
      barsToFailure: n - 1 - bIdx,
    };
  }

  return null;
}
