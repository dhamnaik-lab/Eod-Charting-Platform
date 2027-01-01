/**
 * AD1: Auto Draw engine. Deterministic rules over the bars on screen: an adaptive
 * zigzag picks swing size from the visible range (zoomed out = bigger swings), and
 * trendlines, a channel, support/resistance, key highs/lows, zones and a Fibonacci
 * retracement are derived from those swings. Pure functions; no UI, store or I/O.
 */

export interface AutoDrawBar {
  date: string;
  timestamp?: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface AutoDrawRange {
  startIndex: number;
  endIndex: number;
}

export interface AutoDrawSwing {
  index: number;
  price: number;
  kind: 'high' | 'low';
  /** False for the last, still-forming extreme of the zigzag. */
  confirmed: boolean;
}

export interface AutoDrawCluster {
  price: number;
  touches: number;
  highs: number;
  lows: number;
  firstIndex: number;
  lastIndex: number;
  minPrice: number;
  maxPrice: number;
}

export interface AutoDrawLevel {
  side: 'support' | 'resistance';
  price: number;
  touches: number;
  firstIndex: number;
}

export interface AutoDrawKeyLevel {
  role: 'rangeHigh' | 'rangeLow' | 'swingHigh' | 'swingLow';
  index: number;
  price: number;
}

export interface AutoDrawLine {
  side: 'support' | 'resistance';
  startIndex: number;
  startPrice: number;
  endIndex: number;
  endPrice: number;
  touches: number;
  score: number;
}

export interface AutoDrawChannel {
  base: AutoDrawLine;
  /** Price distance from the base line to the parallel line (positive above, negative below). */
  offset: number;
  oppositeTouches: number;
}

export interface AutoDrawZone {
  startIndex: number;
  endIndex: number;
  low: number;
  high: number;
  touches: number;
  kind: 'support' | 'resistance' | 'both';
}

export interface AutoDrawFib {
  startIndex: number;
  startPrice: number;
  endIndex: number;
  endPrice: number;
  direction: 'up' | 'down';
}

export interface AutoDrawAnalysis {
  range: AutoDrawRange;
  atr: number;
  thresholdMultiplier: number;
  swings: AutoDrawSwing[];
  levels: AutoDrawLevel[];
  keyLevels: AutoDrawKeyLevel[];
  trendlines: AutoDrawLine[];
  channel: AutoDrawChannel | null;
  zones: AutoDrawZone[];
  fib: AutoDrawFib | null;
  lastClose: number;
  changePct: number;
  structure: 'higher-highs-higher-lows' | 'lower-highs-lower-lows' | 'mixed';
}

export type AutoDrawOutcome = { ok: true; analysis: AutoDrawAnalysis } | { ok: false; reason: 'too-few-bars' | 'flat' };

export const AUTO_DRAW_MIN_BARS = 30;
export const AUTO_DRAW_MIN_RANGE_BARS = 60;
/** The default cap of `resolveAutoDrawRange`; the Chart Patterns "Visible range" scan uses it. */
export const AUTO_DRAW_MAX_RANGE_BARS = 800;
/**
 * RF3: Auto Draw itself reads every bar on screen. This is only a safety bound, far above
 * any end-of-day history (50,000 daily bars is about 200 years).
 */
export const AUTO_DRAW_ANALYSIS_MAX_BARS = 50_000;
/** RF3: extra zigzag sizes tried, after 16 x ATR, on a view longer than 800 bars. */
export const AUTO_DRAW_LONG_RANGE_EXTRA_STEPS = 16;
export const AUTO_DRAW_MAX_SWINGS = 10;
export const AUTO_DRAW_ATR_MULTIPLIERS = [1.5, 2, 3, 4, 6, 8, 12, 16] as const;

const CLUSTER_ATR = 0.6;
const KEY_LEVEL_SKIP_ATR = 0.4;
const LINE_TOUCH_ATR = 0.3;
const LINE_CLOSE_TOLERANCE_ATR = 0.25;
const CHANNEL_TOUCH_ATR = 0.5;
const ZONE_MIN_HEIGHT_ATR = 0.8;
const MIN_LINE_BARS = 5;
const MAX_LEVELS_PER_SIDE = 2;
const MAX_ZONES = 3;

/**
 * The visible bars, clamped to whole indices inside the data: at least 60 bars (extended
 * back from the right edge) and at most `maxBars` (800 unless the caller passes another
 * cap; Auto Draw passes `AUTO_DRAW_ANALYSIS_MAX_BARS`). Null when fewer than 30 bars are
 * available.
 */
export function resolveAutoDrawRange(
  barCount: number,
  viewport: AutoDrawRange,
  maxBars: number = AUTO_DRAW_MAX_RANGE_BARS,
): AutoDrawRange | null {
  if (barCount < AUTO_DRAW_MIN_BARS) return null;
  const end = Math.max(0, Math.min(barCount - 1, Math.floor(viewport.endIndex)));
  let start = Math.max(0, Math.min(end, Math.ceil(viewport.startIndex)));
  if (end - start + 1 < AUTO_DRAW_MIN_RANGE_BARS) start = Math.max(0, end - AUTO_DRAW_MIN_RANGE_BARS + 1);
  if (end - start + 1 > maxBars) start = end - maxBars + 1;
  if (end - start + 1 < AUTO_DRAW_MIN_BARS) return null;
  return { startIndex: start, endIndex: end };
}

/** Mean true range over the range (the first bar uses its high-low). */
export function averageTrueRange(bars: readonly AutoDrawBar[], range: AutoDrawRange): number {
  let sum = 0;
  let count = 0;
  for (let i = range.startIndex; i <= range.endIndex; i += 1) {
    const bar = bars[i]!;
    const previous = i > range.startIndex ? bars[i - 1]! : null;
    sum += previous
      ? Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close))
      : bar.high - bar.low;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Alternating swing highs and lows: the direction reverses once price moves `threshold`
 * against the running extreme. The last, still-forming extreme is appended unconfirmed.
 */
export function zigzag(bars: readonly AutoDrawBar[], range: AutoDrawRange, threshold: number): AutoDrawSwing[] {
  const swings: AutoDrawSwing[] = [];
  if (!(threshold > 0) || range.endIndex <= range.startIndex) return swings;
  let mode: 'up' | 'down' | null = null;
  let hi = range.startIndex;
  let lo = range.startIndex;
  for (let i = range.startIndex + 1; i <= range.endIndex; i += 1) {
    const bar = bars[i]!;
    if (mode === null) {
      if (bar.high > bars[hi]!.high) hi = i;
      if (bar.low < bars[lo]!.low) lo = i;
      if (bars[hi]!.high - bars[lo]!.low >= threshold) {
        if (hi > lo) {
          swings.push({ index: lo, price: bars[lo]!.low, kind: 'low', confirmed: true });
          mode = 'up';
        } else {
          swings.push({ index: hi, price: bars[hi]!.high, kind: 'high', confirmed: true });
          mode = 'down';
        }
      }
    } else if (mode === 'up') {
      if (bar.high >= bars[hi]!.high) {
        hi = i;
      } else if (bars[hi]!.high - bar.low >= threshold) {
        swings.push({ index: hi, price: bars[hi]!.high, kind: 'high', confirmed: true });
        mode = 'down';
        lo = i;
      }
    } else if (bar.low <= bars[lo]!.low) {
      lo = i;
    } else if (bar.high - bars[lo]!.low >= threshold) {
      swings.push({ index: lo, price: bars[lo]!.low, kind: 'low', confirmed: true });
      mode = 'up';
      hi = i;
    }
  }
  if (mode === 'up') swings.push({ index: hi, price: bars[hi]!.high, kind: 'high', confirmed: false });
  if (mode === 'down') swings.push({ index: lo, price: bars[lo]!.low, kind: 'low', confirmed: false });
  return swings;
}

/**
 * The first ATR multiplier whose zigzag has at most 10 confirmed swings (the largest one
 * otherwise). RF3: on a view longer than 800 bars the list goes on past 16 (24, 32, 48,
 * 64, ...), because years of bars can still have more than 10 swings at 16 x ATR. Views of
 * up to 800 bars use the same eight sizes as before.
 */
export function adaptiveSwings(
  bars: readonly AutoDrawBar[],
  range: AutoDrawRange,
  atr: number,
): { swings: AutoDrawSwing[]; multiplier: number } {
  const fits = (swings: readonly AutoDrawSwing[]) =>
    swings.filter((swing) => swing.confirmed).length <= AUTO_DRAW_MAX_SWINGS;
  let last = { swings: [] as AutoDrawSwing[], multiplier: AUTO_DRAW_ATR_MULTIPLIERS[0] as number };
  for (const multiplier of AUTO_DRAW_ATR_MULTIPLIERS) {
    const swings = zigzag(bars, range, atr * multiplier);
    last = { swings, multiplier };
    if (fits(swings)) return last;
  }
  if (range.endIndex - range.startIndex + 1 <= AUTO_DRAW_MAX_RANGE_BARS) return last;
  let multiplier = last.multiplier;
  for (let step = 0; step < AUTO_DRAW_LONG_RANGE_EXTRA_STEPS; step += 1) {
    multiplier = step % 2 === 0 ? multiplier * 1.5 : (multiplier * 4) / 3;
    const swings = zigzag(bars, range, atr * multiplier);
    last = { swings, multiplier };
    if (fits(swings)) return last;
  }
  return last;
}

/** Swing prices sorted and merged while within `tolerance` of the running cluster mean. */
export function clusterSwings(swings: readonly AutoDrawSwing[], tolerance: number): AutoDrawCluster[] {
  const sorted = [...swings].sort((a, b) => a.price - b.price || a.index - b.index);
  const clusters: AutoDrawCluster[] = [];
  for (const swing of sorted) {
    const current = clusters[clusters.length - 1];
    if (current && Math.abs(swing.price - current.price) <= tolerance) {
      const touches = current.touches + 1;
      current.price = (current.price * current.touches + swing.price) / touches;
      current.touches = touches;
      current.highs += swing.kind === 'high' ? 1 : 0;
      current.lows += swing.kind === 'low' ? 1 : 0;
      current.firstIndex = Math.min(current.firstIndex, swing.index);
      current.lastIndex = Math.max(current.lastIndex, swing.index);
      current.minPrice = Math.min(current.minPrice, swing.price);
      current.maxPrice = Math.max(current.maxPrice, swing.price);
    } else {
      clusters.push({
        price: swing.price,
        touches: 1,
        highs: swing.kind === 'high' ? 1 : 0,
        lows: swing.kind === 'low' ? 1 : 0,
        firstIndex: swing.index,
        lastIndex: swing.index,
        minPrice: swing.price,
        maxPrice: swing.price,
      });
    }
  }
  return clusters;
}

/** The price of a line at a bar, as it is seen: straight in price, and on a log scale straight in percent. */
function linePriceAt(line: { startIndex: number; startPrice: number; endIndex: number; endPrice: number }, index: number, log: boolean) {
  const part = (index - line.startIndex) / (line.endIndex - line.startIndex);
  if (log && line.startPrice > 0 && line.endPrice > 0) return line.startPrice * (line.endPrice / line.startPrice) ** part;
  return line.startPrice + (line.endPrice - line.startPrice) * part;
}

/**
 * Best rising support line (through swing lows) and best falling resistance line (through
 * swing highs). Closes from the first anchor to the right edge of the range may cross the
 * line by at most 0.25 x ATR, so a line that price has since broken is not drawn (review
 * item 7: before, only the closes between the two anchors were checked).
 * Score: touches (swings within 0.3 x ATR), then how recent and how long the line is.
 */
export function findTrendlines(
  bars: readonly AutoDrawBar[],
  range: AutoDrawRange,
  swings: readonly AutoDrawSwing[],
  atr: number,
  log = false,
): AutoDrawLine[] {
  const span = Math.max(1, range.endIndex - range.startIndex);
  const lines: AutoDrawLine[] = [];
  for (const side of ['support', 'resistance'] as const) {
    const kind = side === 'support' ? 'low' : 'high';
    const points = swings.filter((swing) => swing.kind === kind);
    let best: AutoDrawLine | null = null;
    for (let a = 0; a < points.length; a += 1) {
      for (let b = a + 1; b < points.length; b += 1) {
        const first = points[a]!;
        const second = points[b]!;
        if (second.index - first.index < MIN_LINE_BARS) continue;
        const rising = second.price > first.price;
        if (side === 'support' ? !rising : rising || second.price === first.price) continue;
        const line = { startIndex: first.index, startPrice: first.price, endIndex: second.index, endPrice: second.price };
        let respected = true;
        for (let i = first.index + 1; i <= range.endIndex && respected; i += 1) {
          const value = linePriceAt(line, i, log);
          const close = bars[i]!.close;
          respected = side === 'support'
            ? close >= value - LINE_CLOSE_TOLERANCE_ATR * atr
            : close <= value + LINE_CLOSE_TOLERANCE_ATR * atr;
        }
        if (!respected || !(linePriceAt(line, range.endIndex, log) > 0)) continue;
        const touches = points.filter(
          (point) => point.index >= first.index && Math.abs(point.price - linePriceAt(line, point.index, log)) <= LINE_TOUCH_ATR * atr,
        ).length;
        const score = touches * 10
          + ((second.index - range.startIndex) / span) * 5
          + ((second.index - first.index) / span) * 3;
        if (!best || score > best.score) best = { side, ...line, touches, score };
      }
    }
    if (best) lines.push(best);
  }
  return lines;
}

/**
 * Parallel channel from the best trendline: the opposite line goes through the farthest
 * opposite swing after the line starts, and needs at least 2 opposite swings within 0.5 x ATR.
 * The offset is the distance in price at the first point. On a log scale the lines are the same percent apart.
 */
export function findChannel(
  swings: readonly AutoDrawSwing[],
  trendlines: readonly AutoDrawLine[],
  atr: number,
  log = false,
): AutoDrawChannel | null {
  const ranked = [...trendlines].sort((a, b) => b.score - a.score);
  for (const base of ranked) {
    const oppositeKind = base.side === 'support' ? 'high' : 'low';
    const opposite = swings.filter((swing) => swing.kind === oppositeKind && swing.index >= base.startIndex);
    if (opposite.length < 2) continue;
    /** How much a price at the first point grows up to this bar. */
    const growth = (index: number) => (log ? linePriceAt(base, index, log) / base.startPrice : 1);
    const distances = opposite.map((swing) => (swing.price - linePriceAt(base, swing.index, log)) / growth(swing.index));
    const offset = base.side === 'support' ? Math.max(...distances) : Math.min(...distances);
    if (base.side === 'support' ? !(offset > 0) : !(offset < 0)) continue;
    const oppositeTouches = distances.filter((distance, at) =>
      Math.abs(distance - offset) * growth(opposite[at]!.index) <= CHANNEL_TOUCH_ATR * atr).length;
    if (oppositeTouches >= 2) return { base, offset, oppositeTouches };
  }
  return null;
}

/** Up to 3 zones from swing clusters with 3+ touches, each at least 0.8 x ATR tall. */
export function findZones(clusters: readonly AutoDrawCluster[], range: AutoDrawRange, atr: number): AutoDrawZone[] {
  return clusters
    .filter((cluster) => cluster.touches >= 3)
    .sort((a, b) => b.touches - a.touches || b.lastIndex - a.lastIndex)
    .slice(0, MAX_ZONES)
    .map((cluster) => {
      const minHeight = ZONE_MIN_HEIGHT_ATR * atr;
      let low = cluster.minPrice;
      let high = cluster.maxPrice;
      if (high - low < minHeight) {
        const pad = (minHeight - (high - low)) / 2;
        low -= pad;
        high += pad;
      }
      return {
        startIndex: cluster.firstIndex,
        endIndex: range.endIndex,
        low,
        high,
        touches: cluster.touches,
        kind: cluster.highs > 0 && cluster.lows > 0 ? 'both' : cluster.lows > 0 ? 'support' : 'resistance',
      };
    });
}

/** Nearest 2 support clusters below and 2 resistance clusters above the last close (2+ touches each). */
export function findLevels(clusters: readonly AutoDrawCluster[], lastClose: number, excluded: readonly AutoDrawCluster[] = []) {
  const usable = clusters.filter((cluster) => cluster.touches >= 2 && !excluded.includes(cluster));
  const toLevel = (side: AutoDrawLevel['side']) => (cluster: AutoDrawCluster): AutoDrawLevel => ({
    side,
    price: cluster.price,
    touches: cluster.touches,
    firstIndex: cluster.firstIndex,
  });
  const support = usable
    .filter((cluster) => cluster.price < lastClose)
    .sort((a, b) => b.price - a.price)
    .slice(0, MAX_LEVELS_PER_SIDE)
    .map(toLevel('support'));
  const resistance = usable
    .filter((cluster) => cluster.price > lastClose)
    .sort((a, b) => a.price - b.price)
    .slice(0, MAX_LEVELS_PER_SIDE)
    .map(toLevel('resistance'));
  return [...support, ...resistance];
}

/** Range high/low and the last confirmed swing high/low, skipping any within 0.4 x ATR of a shown level. */
export function findKeyLevels(
  bars: readonly AutoDrawBar[],
  range: AutoDrawRange,
  swings: readonly AutoDrawSwing[],
  shownPrices: readonly number[],
  atr: number,
): AutoDrawKeyLevel[] {
  let highIndex = range.startIndex;
  let lowIndex = range.startIndex;
  for (let i = range.startIndex + 1; i <= range.endIndex; i += 1) {
    if (bars[i]!.high > bars[highIndex]!.high) highIndex = i;
    if (bars[i]!.low < bars[lowIndex]!.low) lowIndex = i;
  }
  const confirmed = swings.filter((swing) => swing.confirmed);
  const lastHigh = [...confirmed].reverse().find((swing) => swing.kind === 'high');
  const lastLow = [...confirmed].reverse().find((swing) => swing.kind === 'low');
  const candidates: AutoDrawKeyLevel[] = [
    { role: 'rangeHigh', index: highIndex, price: bars[highIndex]!.high },
    { role: 'rangeLow', index: lowIndex, price: bars[lowIndex]!.low },
    ...(lastHigh ? [{ role: 'swingHigh' as const, index: lastHigh.index, price: lastHigh.price }] : []),
    ...(lastLow ? [{ role: 'swingLow' as const, index: lastLow.index, price: lastLow.price }] : []),
  ];
  const kept: AutoDrawKeyLevel[] = [];
  const taken = [...shownPrices];
  for (const candidate of candidates) {
    if (taken.some((price) => Math.abs(price - candidate.price) <= KEY_LEVEL_SKIP_ATR * atr)) continue;
    kept.push(candidate);
    taken.push(candidate.price);
  }
  return kept;
}

/** Fibonacci retracement from the earlier to the later of the range low and high. */
export function findFib(bars: readonly AutoDrawBar[], range: AutoDrawRange): AutoDrawFib | null {
  let highIndex = range.startIndex;
  let lowIndex = range.startIndex;
  for (let i = range.startIndex + 1; i <= range.endIndex; i += 1) {
    if (bars[i]!.high > bars[highIndex]!.high) highIndex = i;
    if (bars[i]!.low < bars[lowIndex]!.low) lowIndex = i;
  }
  if (highIndex === lowIndex || !(bars[highIndex]!.high > bars[lowIndex]!.low)) return null;
  return lowIndex < highIndex
    ? { startIndex: lowIndex, startPrice: bars[lowIndex]!.low, endIndex: highIndex, endPrice: bars[highIndex]!.high, direction: 'up' }
    : { startIndex: highIndex, startPrice: bars[highIndex]!.high, endIndex: lowIndex, endPrice: bars[lowIndex]!.low, direction: 'down' };
}

/** Direction of the last two confirmed swing highs and lows. */
function structureOf(swings: readonly AutoDrawSwing[]): AutoDrawAnalysis['structure'] {
  const confirmed = swings.filter((swing) => swing.confirmed);
  const highs = confirmed.filter((swing) => swing.kind === 'high').slice(-2);
  const lows = confirmed.filter((swing) => swing.kind === 'low').slice(-2);
  if (highs.length < 2 || lows.length < 2) return 'mixed';
  if (highs[1]!.price > highs[0]!.price && lows[1]!.price > lows[0]!.price) return 'higher-highs-higher-lows';
  if (highs[1]!.price < highs[0]!.price && lows[1]!.price < lows[0]!.price) return 'lower-highs-lower-lows';
  return 'mixed';
}

/** Full Auto Draw analysis of the visible bars. */
/** `log` when the chart has a log scale: its lines are straight there. */
export function analyzeAutoDraw(bars: readonly AutoDrawBar[], viewport: AutoDrawRange, log = false): AutoDrawOutcome {
  // RF3: every bar on screen, not only the right-most 800.
  const range = resolveAutoDrawRange(bars.length, viewport, AUTO_DRAW_ANALYSIS_MAX_BARS);
  if (!range) return { ok: false, reason: 'too-few-bars' };
  const atr = averageTrueRange(bars, range);
  if (!(atr > 0)) return { ok: false, reason: 'flat' };
  const { swings, multiplier } = adaptiveSwings(bars, range, atr);
  const lastClose = bars[range.endIndex]!.close;
  const firstClose = bars[range.startIndex]!.close;
  const clusters = clusterSwings(swings, CLUSTER_ATR * atr);
  const zoneClusters = clusters
    .filter((cluster) => cluster.touches >= 3)
    .sort((a, b) => b.touches - a.touches || b.lastIndex - a.lastIndex)
    .slice(0, MAX_ZONES);
  const zones = findZones(clusters, range, atr);
  const levels = findLevels(clusters, lastClose, zoneClusters);
  const allLines = findTrendlines(bars, range, swings, atr, log);
  const channel = findChannel(swings, allLines, atr, log);
  const trendlines = channel ? allLines.filter((line) => line !== channel.base) : allLines;
  const shownPrices = [...levels.map((level) => level.price), ...zoneClusters.map((cluster) => cluster.price)];
  const keyLevels = findKeyLevels(bars, range, swings, shownPrices, atr);
  return {
    ok: true,
    analysis: {
      range,
      atr,
      thresholdMultiplier: multiplier,
      swings,
      levels,
      keyLevels,
      trendlines,
      channel,
      zones,
      fib: findFib(bars, range),
      lastClose,
      changePct: firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0,
      structure: structureOf(swings),
    },
  };
}
