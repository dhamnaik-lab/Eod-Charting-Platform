import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type {
  ChartPatternGeometry,
  ChartPatternPivot,
  ChartPatternResultDetails,
} from '@/features/chartPatterns/types';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns/definitions';
import { enrichChartPatternResults } from '@/features/chartPatterns/qualityScoring';
import { classifyPreBreakoutProximity, enrichPatternLifecycles } from '@/features/chartPatterns/lifecycle';
import { round } from '@/features/chartPatterns/primitives';
import {
  AUTO_DRAW_ATR_MULTIPLIERS,
  averageTrueRange,
  resolveAutoDrawRange,
  zigzag,
  type AutoDrawRange,
} from '@/features/autoDraw/engine';

/**
 * VS1: whole-chart pattern scan sized to the visible range. Pure functions; no UI or I/O.
 *
 * The existing detectors look back a fixed number of bars from one end bar. This scan
 * instead reads the swing structure of the bars on screen:
 * 1. swings: the Auto Draw zigzag over the visible range at up to three sizes (at most
 *    8, 16 and 30 confirmed swings), so a pattern is found at its natural size;
 * 2. shapes: runs of alternating swings are matched to Double / Triple Tops and Bottoms,
 *    Head & Shoulders (and Inverse), Ascending / Descending / Symmetrical Triangles,
 *    Rising / Falling Wedges and Rectangles;
 * 3. status: the bars after the last swing decide completed (a close through the neckline
 *    or boundary) or developing (still inside, within one pattern length);
 * 4. each candidate becomes a normal ScannerResult with the existing geometry, quality
 *    score (`enrichChartPatternResults`) and lifecycle (`enrichPatternLifecycles`);
 * 5. selection: best quality first (then longer), no two drawn spans (lead-in to
 *    breakout) overlapping in time
 *    unless nesting is allowed.
 * Nothing after the visible range's last bar is read.
 */

export const VISIBLE_SCAN_SWING_TARGETS = [8, 16, 30] as const;
export const VISIBLE_SCAN_DEFAULT_MAX_RESULTS = 8;
/** A pattern must be at least this many ATRs tall. */
const MIN_HEIGHT_ATR = 2;
/** Double / Triple: extremes within this share of the pattern height. */
const REVERSAL_EXTREME_TOLERANCE = 0.2;
/** Head & Shoulders: shoulders within, and head beyond them by, these shares of the height. */
const HS_SHOULDER_TOLERANCE = 0.35;
const HS_MIN_HEAD_MARGIN = 0.15;
const HS_MAX_NECKLINE_TILT = 0.35;
/** Triangles, wedges, rectangles. */
const LINE_FIT_ATR = 0.5;
const CLOSE_CONTAINMENT_ATR = 0.5;
const FLAT_LINE_ATR = 0.5;
const MAX_CONVERGENCE_RATIO = 0.75;
const MIN_STRUCTURE_SWINGS = 4;
const MAX_STRUCTURE_SWINGS = 8;
const MIN_STRUCTURE_BARS = 10;

export interface VisibleScanOptions {
  /** Only these scanner ids are reported (all supported ids when omitted). */
  scannerIds?: readonly string[];
  /** Keep a smaller pattern that lies wholly inside a chosen larger one. */
  allowNested?: boolean;
  maxResults?: number;
  minQuality?: number;
}

export interface VisibleScanOutput {
  range: AutoDrawRange;
  atr: number;
  /** Candidates found before selection (all scales). */
  candidateCount: number;
  /** Chosen patterns, oldest first. */
  results: ScannerResult[];
}

/** Scanner ids this scan can report. */
export const VISIBLE_SCAN_SCANNER_IDS = [
  'chart_double_top',
  'chart_double_bottom',
  'chart_triple_top',
  'chart_triple_bottom',
  'chart_head_shoulders',
  'chart_inverse_head_shoulders',
  'chart_ascending_triangle',
  'chart_descending_triangle',
  'chart_symmetrical_triangle',
  'chart_rising_wedge_top',
  'chart_falling_wedge_bottom',
  'chart_rectangle_range',
] as const;

export interface VisibleScanSwing {
  index: number;
  price: number;
  kind: 'high' | 'low';
}

type Status = { kind: 'completed'; index: number } | { kind: 'developing' };

export interface VisibleScanCandidate {
  scannerId: (typeof VISIBLE_SCAN_SCANNER_IDS)[number];
  direction: 'bullish' | 'bearish' | 'neutral';
  /** First and last pattern pivot: the span used for overlap. */
  bodyStart: number;
  bodyEnd: number;
  /** VS3: first and last bar the pattern is drawn over (lead-in to breakout); used for overlap. */
  spanStart: number;
  spanEnd: number;
  status: Status;
  /** Breakout trigger at the end bar (completed) or at the last visible bar (developing). */
  trigger: number;
  pivots: VisibleScanSwing[];
  details: Partial<ChartPatternResultDetails>;
  geometry: ChartPatternGeometry;
  multiplier: number;
}

export function scanVisibleChartPatterns(
  target: { exchange: string; symbol: string },
  bars: readonly EodBar[],
  viewport: AutoDrawRange,
  options: VisibleScanOptions = {},
): VisibleScanOutput | null {
  const range = resolveAutoDrawRange(bars.length, viewport);
  if (!range) return null;
  const atr = averageTrueRange(bars, range);
  if (!(atr > 0)) return null;
  const allowed = new Set<string>(options.scannerIds ?? VISIBLE_SCAN_SCANNER_IDS);

  const candidates = findVisibleScanCandidates(bars, range, atr);
  const wanted = candidates.filter((candidate) => allowed.has(candidate.scannerId));

  // Score and stage every candidate with the existing, causal rules (bars up to the range end).
  const causalBars = bars.slice(0, range.endIndex + 1) as EodBar[];
  const lastBar = causalBars[causalBars.length - 1]!;
  const results = enrichPatternLifecycles(
    enrichChartPatternResults(
      wanted.map((candidate) => toResult(target, causalBars, candidate, atr, lastBar)),
      causalBars,
    ),
    causalBars,
  );

  const chosen = selectVisibleScanPatterns(
    results.map((result, i) => ({
      result,
      // VS3: overlap is judged on the drawn span, not only first-to-last pivot.
      bodyStart: wanted[i]!.spanStart,
      bodyEnd: wanted[i]!.spanEnd,
      quality: result.chartPattern?.qualityScore ?? result.score ?? 0,
      pivotKey: visibleScanPivotKey(wanted[i]!),
    })),
    options,
  );
  return { range, atr, candidateCount: candidates.length, results: chosen.map(({ result }) => result) };
}

/** Every candidate at every swing size, before scoring and selection. */
export function findVisibleScanCandidates(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
): VisibleScanCandidate[] {
  const candidates: VisibleScanCandidate[] = [];
  for (const { multiplier, swings } of visibleScanSwingScales(bars, range, atr)) {
    candidates.push(...findCandidates(bars, range, atr, swings, multiplier));
  }
  return candidates;
}

/**
 * The same pattern found at two swing sizes has the same pivots. Used so "Show nested
 * patterns" does not draw it twice.
 */
export function visibleScanPivotKey(candidate: Pick<VisibleScanCandidate, 'scannerId' | 'pivots'>): string {
  return `${candidate.scannerId}@${candidate.pivots.map((pivot) => pivot.index).join(',')}`;
}

/**
 * Best quality first (then the longer pattern, then the earlier one); a pattern whose span
 * overlaps one already chosen is dropped, unless nesting is allowed and one lies wholly
 * inside the other. Even with nesting, the same pattern twice (same pattern type with the
 * same pivots, or the same drawn span) is dropped. Returned oldest first.
 */
export function selectVisibleScanPatterns<T extends { bodyStart: number; bodyEnd: number; quality: number; pivotKey?: string; result: { scannerId: string } }>(
  entries: readonly T[],
  options: Pick<VisibleScanOptions, 'allowNested' | 'maxResults' | 'minQuality'> = {},
): T[] {
  const minQuality = options.minQuality ?? 0;
  const maxResults = options.maxResults ?? VISIBLE_SCAN_DEFAULT_MAX_RESULTS;
  const ranked = entries
    .filter((entry) => entry.quality >= minQuality)
    .sort((a, b) =>
      b.quality - a.quality ||
      (b.bodyEnd - b.bodyStart) - (a.bodyEnd - a.bodyStart) ||
      a.bodyStart - b.bodyStart ||
      a.result.scannerId.localeCompare(b.result.scannerId));
  const chosen: T[] = [];
  for (const entry of ranked) {
    if (chosen.length >= maxResults) break;
    const clash = chosen.some((other) => {
      const overlaps = entry.bodyStart <= other.bodyEnd && other.bodyStart <= entry.bodyEnd;
      if (!overlaps) return false;
      if (!options.allowNested) return true;
      if (isSameVisibleScanPattern(entry, other)) return true;
      const inside =
        (entry.bodyStart >= other.bodyStart && entry.bodyEnd <= other.bodyEnd) ||
        (other.bodyStart >= entry.bodyStart && other.bodyEnd <= entry.bodyEnd);
      return !inside;
    });
    if (!clash) chosen.push(entry);
  }
  return chosen.sort((a, b) => a.bodyStart - b.bodyStart);
}

function isSameVisibleScanPattern(
  a: { bodyStart: number; bodyEnd: number; pivotKey?: string; result: { scannerId: string } },
  b: { bodyStart: number; bodyEnd: number; pivotKey?: string; result: { scannerId: string } },
): boolean {
  if (a.result.scannerId !== b.result.scannerId) return false;
  if (a.pivotKey !== undefined && a.pivotKey === b.pivotKey) return true;
  return a.bodyStart === b.bodyStart && a.bodyEnd === b.bodyEnd;
}

/** Confirmed zigzag swings at up to three sizes (deduplicated by ATR multiplier). */
export function visibleScanSwingScales(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
): Array<{ multiplier: number; swings: VisibleScanSwing[] }> {
  const scales: Array<{ multiplier: number; swings: VisibleScanSwing[] }> = [];
  for (const target of VISIBLE_SCAN_SWING_TARGETS) {
    let chosen: { multiplier: number; swings: VisibleScanSwing[] } | null = null;
    for (const multiplier of AUTO_DRAW_ATR_MULTIPLIERS) {
      const swings = zigzag(bars, range, atr * multiplier)
        .filter((swing) => swing.confirmed)
        .map(({ index, price, kind }) => ({ index, price, kind }));
      chosen = { multiplier, swings };
      if (swings.length <= target) break;
    }
    if (chosen && !scales.some((scale) => scale.multiplier === chosen!.multiplier)) scales.push(chosen);
  }
  return scales;
}

function findCandidates(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
  swings: VisibleScanSwing[],
  multiplier: number,
): VisibleScanCandidate[] {
  const found: VisibleScanCandidate[] = [];
  for (let i = 0; i < swings.length; i += 1) {
    for (const top of [true, false]) {
      for (const count of [2, 3] as const) {
        const reversal = matchReversal(bars, range, atr, swings, i, count, top);
        if (reversal) found.push({ ...reversal, multiplier });
      }
      const headShoulders = matchHeadShoulders(bars, range, atr, swings, i, top);
      if (headShoulders) found.push({ ...headShoulders, multiplier });
    }
    // The longest run of 4-8 swings from here that fits a structure.
    for (let j = Math.min(swings.length - 1, i + MAX_STRUCTURE_SWINGS - 1); j >= i + MIN_STRUCTURE_SWINGS - 1; j -= 1) {
      const structure = matchStructure(bars, range, atr, swings.slice(i, j + 1));
      if (structure) {
        found.push({ ...structure, multiplier });
        break;
      }
    }
  }
  return found;
}

/**
 * Scan the bars after the last pivot, up to `limit` bars and the range end: a close beyond
 * the trigger completes the pattern; a close beyond `invalidation` first rejects it. With
 * no breakout yet, the pattern is developing if the range ends within `limit` bars.
 */
function resolveBreakout(
  bars: readonly EodBar[],
  from: number,
  rangeEnd: number,
  limit: number,
  triggerAt: (index: number) => number,
  invalidation: number,
  up: boolean,
): Status | null {
  const last = Math.min(rangeEnd, from + limit - 1);
  for (let k = from; k <= last; k += 1) {
    const close = bars[k]!.close;
    if (up ? close > triggerAt(k) : close < triggerAt(k)) return { kind: 'completed', index: k };
    if (up ? close < invalidation : close > invalidation) return null;
  }
  return rangeEnd - from + 1 <= limit ? { kind: 'developing' } : null;
}

/** Double / Triple Top (top) or Bottom: [lead-in, P1, mid, P2 (, mid, P3)]. */
function matchReversal(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
  swings: VisibleScanSwing[],
  i: number,
  count: 2 | 3,
  top: boolean,
): Omit<VisibleScanCandidate, 'multiplier'> | null {
  const length = count * 2;
  if (i + length > swings.length) return null;
  const run = swings.slice(i, i + length);
  if (run[0]!.kind !== (top ? 'low' : 'high')) return null;
  const pivots = run.filter((_, k) => k % 2 === 1);
  const mids = run.filter((_, k) => k > 0 && k % 2 === 0);
  const extremes = pivots.map((pivot) => pivot.price);
  const neckline = top ? Math.min(...mids.map((mid) => mid.price)) : Math.max(...mids.map((mid) => mid.price));
  const height = top ? Math.max(...extremes) - neckline : neckline - Math.min(...extremes);
  if (height < MIN_HEIGHT_ATR * atr) return null;
  if (Math.max(...extremes) - Math.min(...extremes) > REVERSAL_EXTREME_TOLERANCE * height) return null;
  // A prior move into the pattern: the lead-in swing starts beyond (or near) the neckline.
  const leadIn = run[0]!.price;
  if (top ? leadIn > neckline + 0.1 * height : leadIn < neckline - 0.1 * height) return null;
  const first = pivots[0]!;
  const last = pivots[pivots.length - 1]!;
  if (last.index - first.index < 5 * (count - 1)) return null;
  const span = last.index - first.index;
  const invalidation = top ? Math.max(...extremes) : Math.min(...extremes);
  const status = resolveBreakout(bars, last.index + 1, range.endIndex, span, () => neckline, invalidation, !top);
  if (!status) return null;

  const scannerId = top
    ? (count === 3 ? 'chart_triple_top' : 'chart_double_top')
    : (count === 3 ? 'chart_triple_bottom' : 'chart_double_bottom');
  const endIndex = status.kind === 'completed' ? status.index : range.endIndex;
  const label = top ? 'H' : 'L';
  const geometry: ChartPatternGeometry = {
    family: count === 3 ? 'triple-top-bottom' : 'double-top-bottom',
    zones: [{
      id: 'reversal-base',
      role: 'base',
      startDate: bars[first.index]!.date,
      endDate: bars[last.index]!.date,
      low: round(Math.min(neckline, ...extremes), 4),
      high: round(Math.max(neckline, ...extremes), 4),
      fillOpacity: 0.08,
    }],
    pivotMarkers: pivots.map((pivot, k) => ({
      id: `pivot-${k + 1}`,
      label: `${label}${k + 1}`,
      kind: pivot.kind,
      index: pivot.index,
      date: bars[pivot.index]!.date,
      price: pivot.price,
    })),
    trendLines: [{
      id: 'confirmation-level',
      label: top ? 'Support' : 'Neckline',
      role: top ? 'support' : 'neckline',
      start: { index: first.index, date: bars[first.index]!.date, price: neckline },
      end: { index: endIndex, date: bars[endIndex]!.date, price: neckline },
      extendRight: true,
    }],
  };
  const average = round(extremes.reduce((sum, value) => sum + value, 0) / extremes.length, 4);
  return {
    scannerId,
    direction: top ? 'bearish' : 'bullish',
    bodyStart: first.index,
    bodyEnd: last.index,
    // The W / M is drawn from at most half a pivot gap before the first pivot.
    spanStart: Math.max(range.startIndex, first.index - Math.max(1, Math.floor((pivots[1]!.index - first.index) / 2))),
    spanEnd: endIndex,
    status,
    trigger: neckline,
    pivots,
    geometry,
    details: top
      ? { breakoutLevel: neckline, supportLevel: neckline, resistanceLevel: average }
      : { breakoutLevel: neckline, necklineLevel: neckline, supportLevel: average },
  };
}

/** Head & Shoulders (top) or Inverse: [lead-in, LS, N1, Head, N2, RS]. */
function matchHeadShoulders(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
  swings: VisibleScanSwing[],
  i: number,
  top: boolean,
): Omit<VisibleScanCandidate, 'multiplier'> | null {
  if (i + 6 > swings.length) return null;
  const [leadIn, ls, n1, head, n2, rs] = swings.slice(i, i + 6) as [VisibleScanSwing, VisibleScanSwing, VisibleScanSwing, VisibleScanSwing, VisibleScanSwing, VisibleScanSwing];
  if (leadIn.kind !== (top ? 'low' : 'high')) return null;
  const sign = top ? 1 : -1;
  const necklineAt = (k: number) => n1.price + ((n2.price - n1.price) * (k - n1.index)) / (n2.index - n1.index);
  const height = sign * (head.price - necklineAt(head.index));
  if (height < MIN_HEIGHT_ATR * atr) return null;
  if (Math.abs(ls.price - rs.price) > HS_SHOULDER_TOLERANCE * height) return null;
  if (Math.min(sign * (head.price - ls.price), sign * (head.price - rs.price)) < HS_MIN_HEAD_MARGIN * height) return null;
  if (Math.abs(n1.price - n2.price) > HS_MAX_NECKLINE_TILT * height) return null;
  // A prior move into the pattern: the lead-in swing lies beyond the neckline.
  if (top ? leadIn.price > Math.min(n1.price, n2.price) : leadIn.price < Math.max(n1.price, n2.price)) return null;
  const span = rs.index - ls.index;
  const status = resolveBreakout(bars, rs.index + 1, range.endIndex, span, necklineAt, head.price, !top);
  if (!status) return null;

  const endIndex = status.kind === 'completed' ? status.index : range.endIndex;
  const trigger = round(necklineAt(endIndex), 4);
  const markers: Array<[string, string, VisibleScanSwing]> = [
    ['left-shoulder', 'LS', ls],
    ['neckline-1', 'N1', n1],
    ['head', 'H', head],
    ['neckline-2', 'N2', n2],
    ['right-shoulder', 'RS', rs],
  ];
  const point = (swing: VisibleScanSwing) => ({ index: swing.index, date: bars[swing.index]!.date, price: swing.price });
  return {
    scannerId: top ? 'chart_head_shoulders' : 'chart_inverse_head_shoulders',
    direction: top ? 'bearish' : 'bullish',
    bodyStart: ls.index,
    bodyEnd: rs.index,
    spanStart: ls.index,
    spanEnd: endIndex,
    status,
    trigger,
    pivots: [ls, n1, head, n2, rs],
    geometry: {
      family: 'head-and-shoulders',
      pivotMarkers: markers.map(([id, label, swing]) => ({ id, label, kind: swing.kind, ...point(swing) })),
      trendLines: [{
        id: 'neckline',
        label: 'Neckline',
        role: 'neckline',
        start: point(n1),
        end: point(n2),
        extendRight: true,
      }],
    },
    details: top
      ? { breakoutLevel: trigger, necklineLevel: trigger, supportLevel: trigger, resistanceLevel: head.price }
      : { breakoutLevel: trigger, necklineLevel: trigger, resistanceLevel: trigger, supportLevel: head.price },
  };
}

function fitLine(points: VisibleScanSwing[]): { slope: number; intercept: number } {
  const n = points.length;
  const sumX = points.reduce((sum, p) => sum + p.index, 0);
  const sumY = points.reduce((sum, p) => sum + p.price, 0);
  const sumXY = points.reduce((sum, p) => sum + p.index * p.price, 0);
  const sumXX = points.reduce((sum, p) => sum + p.index * p.index, 0);
  const denominator = n * sumXX - sumX * sumX;
  const slope = denominator === 0 ? 0 : (n * sumXY - sumX * sumY) / denominator;
  return { slope, intercept: (sumY - slope * sumX) / n };
}

/** Triangles, wedges and rectangles from a run of 4-8 alternating swings. */
function matchStructure(
  bars: readonly EodBar[],
  range: AutoDrawRange,
  atr: number,
  run: VisibleScanSwing[],
): Omit<VisibleScanCandidate, 'multiplier'> | null {
  const highs = run.filter((swing) => swing.kind === 'high');
  const lows = run.filter((swing) => swing.kind === 'low');
  if (highs.length < 2 || lows.length < 2) return null;
  const upper = fitLine(highs);
  const lower = fitLine(lows);
  const upperAt = (k: number) => upper.slope * k + upper.intercept;
  const lowerAt = (k: number) => lower.slope * k + lower.intercept;
  if (highs.some((p) => Math.abs(p.price - upperAt(p.index)) > LINE_FIT_ATR * atr)) return null;
  if (lows.some((p) => Math.abs(p.price - lowerAt(p.index)) > LINE_FIT_ATR * atr)) return null;
  const start = run[0]!.index;
  const end = run[run.length - 1]!.index;
  const span = end - start;
  if (span < MIN_STRUCTURE_BARS) return null;
  for (let k = start; k <= end; k += 1) {
    const close = bars[k]!.close;
    if (close > upperAt(k) + CLOSE_CONTAINMENT_ATR * atr || close < lowerAt(k) - CLOSE_CONTAINMENT_ATR * atr) return null;
  }
  const gapStart = upperAt(start) - lowerAt(start);
  const gapEnd = upperAt(end) - lowerAt(end);
  if (!(gapStart > 0 && gapEnd > 0) || gapStart < MIN_HEIGHT_ATR * atr) return null;
  const upperMove = upper.slope * span;
  const lowerMove = lower.slope * span;
  const flat = (move: number) => Math.abs(move) <= FLAT_LINE_ATR * atr;
  const converging = gapEnd <= MAX_CONVERGENCE_RATIO * gapStart;

  let scannerId: VisibleScanCandidate['scannerId'];
  let breakoutSide: 'up' | 'down' | null;
  if (flat(upperMove) && flat(lowerMove)) {
    scannerId = 'chart_rectangle_range';
    breakoutSide = null;
  } else if (flat(upperMove) && lowerMove > 0 && converging) {
    scannerId = 'chart_ascending_triangle';
    breakoutSide = 'up';
  } else if (flat(lowerMove) && upperMove < 0 && converging) {
    scannerId = 'chart_descending_triangle';
    breakoutSide = 'down';
  } else if (upperMove < 0 && lowerMove > 0 && converging) {
    scannerId = 'chart_symmetrical_triangle';
    breakoutSide = null;
  } else if (upperMove > 0 && lowerMove > upperMove && converging) {
    scannerId = 'chart_rising_wedge_top';
    breakoutSide = 'down';
  } else if (lowerMove < 0 && upperMove < lowerMove && converging) {
    scannerId = 'chart_falling_wedge_bottom';
    breakoutSide = 'up';
  } else {
    return null;
  }

  // A close beyond either line ends the pattern: the expected side completes it, the other rejects it.
  let status: Status | null = null;
  let side: 'up' | 'down' | null = breakoutSide;
  const last = Math.min(range.endIndex, end + span);
  for (let k = end + 1; k <= last && !status; k += 1) {
    const close = bars[k]!.close;
    const broke = close > upperAt(k) ? 'up' : close < lowerAt(k) ? 'down' : null;
    if (!broke) continue;
    if (breakoutSide && broke !== breakoutSide) return null;
    side = broke;
    status = { kind: 'completed', index: k };
  }
  if (!status) {
    if (range.endIndex - end > span) return null;
    status = { kind: 'developing' };
  }

  const endIndex = status.kind === 'completed' ? status.index : range.endIndex;
  const upperEnd = round(upperAt(endIndex), 4);
  const lowerEnd = round(lowerAt(endIndex), 4);
  const direction: VisibleScanCandidate['direction'] = side === 'up' ? 'bullish' : side === 'down' ? 'bearish' : 'neutral';
  const trigger = side === 'down' ? lowerEnd : upperEnd;
  const firstHigh = highs[0]!;
  const firstLow = lows[0]!;
  const isRange = scannerId === 'chart_rectangle_range';
  const isTriangle = scannerId.includes('triangle');
  const flatUpper = scannerId === 'chart_ascending_triangle' || isRange;
  const flatLower = scannerId === 'chart_descending_triangle' || isRange;
  const geometry: ChartPatternGeometry = {
    family: isRange ? 'range' : isTriangle ? 'triangle' : 'wedge',
    trendLines: [
      {
        id: 'upper-boundary',
        label: 'Upper boundary',
        role: flatUpper ? 'resistance' : 'upper',
        start: { index: firstHigh.index, date: bars[firstHigh.index]!.date, price: round(upperAt(firstHigh.index), 4) },
        end: { index: endIndex, date: bars[endIndex]!.date, price: upperEnd },
        extendRight: false,
      },
      {
        id: 'lower-boundary',
        label: 'Lower boundary',
        role: flatLower ? 'support' : 'lower',
        start: { index: firstLow.index, date: bars[firstLow.index]!.date, price: round(lowerAt(firstLow.index), 4) },
        end: { index: endIndex, date: bars[endIndex]!.date, price: lowerEnd },
        extendRight: false,
      },
    ],
  };
  return {
    scannerId,
    direction,
    bodyStart: start,
    bodyEnd: end,
    spanStart: start,
    spanEnd: endIndex,
    status,
    trigger,
    pivots: run,
    geometry,
    details: { breakoutLevel: trigger, resistanceLevel: upperEnd, supportLevel: lowerEnd },
  };
}

const DEFINITIONS = new Map(chartPatternScannerDefinitions.map((definition) => [definition.id, definition]));

function toResult(
  target: { exchange: string; symbol: string },
  bars: readonly EodBar[],
  candidate: VisibleScanCandidate,
  atr: number,
  lastBar: EodBar,
): ScannerResult {
  const definition = DEFINITIONS.get(candidate.scannerId)!;
  const endIndex = candidate.status.kind === 'completed' ? candidate.status.index : bars.length - 1;
  const endBar = bars[endIndex]!;
  const pivots: ChartPatternPivot[] = candidate.pivots.map((pivot) => ({
    index: pivot.index,
    date: bars[pivot.index]!.date,
    price: pivot.price,
    kind: pivot.kind,
  }));
  const proximity = candidate.status.kind === 'developing'
    ? classifyPreBreakoutProximity(lastBar.close, candidate.trigger, atr)
    : null;
  const name = definition.name;
  return {
    symbol: target.symbol,
    exchange: target.exchange,
    scannerId: definition.id,
    scannerName: name,
    categoryId: definition.categoryId,
    categoryName: definition.categoryName,
    date: endBar.date,
    matched: true,
    direction: candidate.direction,
    score: 70,
    reasons: [
      proximity
        ? `Visible-range scan: ${proximity.stage === 'near-breakout' ? 'near breakout' : 'developing'}, ${proximity.distancePct}% from trigger (${round(candidate.trigger, 4)})`
        : `Visible-range scan: closed through ${round(candidate.trigger, 4)}`,
    ],
    values: {
      visible_scan_atr_multiplier: candidate.multiplier,
      pattern_bars: candidate.bodyEnd - candidate.bodyStart + 1,
      ...(proximity ? { breakout_distance_pct: proximity.distancePct, breakout_distance_atr: proximity.distanceAtr } : {}),
    },
    chartPattern: {
      family: definition.chartPattern?.family ?? 'reversal',
      confidence: 70,
      patternStartDate: bars[candidate.bodyStart]!.date,
      patternEndDate: endBar.date,
      pivots,
      geometry: {
        ...candidate.geometry,
        labels: [{ id: 'pattern', text: name, point: { index: endIndex, date: endBar.date, price: candidate.trigger } }],
      },
      ...candidate.details,
      ...(proximity
        ? {
            lifecycle: {
              stage: proximity.stage,
              asOfDate: lastBar.date,
              breakoutDistancePct: proximity.distancePct,
              breakoutDistanceAtr: proximity.distanceAtr,
            },
          }
        : {}),
    },
    warnings: [],
    source: 'EODChartPatternVisibleScan_v1',
    generatedAt: new Date().toISOString(),
  };
}
