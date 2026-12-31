import type {
  ChartType,
  OHLCBar,
  RenkoAnchorPolicy,
  RenkoBrickDirection,
  RenkoPriceSource,
  RenkoSettings,
  RenkoWickMode,
} from '@/engine/types';
import type { WorkspaceTimeframe } from '@/features/workspace/workspacePersistence';
import { isIntradayChartTimeframe } from '@/engine/chartTimeframeKind';
import { isRenkoBarSeries } from '@/engine/drawingAnchorBars';
import { aggregateBars } from '@/features/charts/chartDataUtils';
import type { Weekday } from '@/features/intraday/intradaySettings';

export const DEFAULT_RENKO_BRICK_SIZE = 10;
export const MIN_RENKO_BRICK_SIZE = 0.05;
export const DEFAULT_RENKO_PERCENT = 1;
export const MIN_RENKO_PERCENT = 0.0001;
export const DEFAULT_RENKO_ATR_PERIOD = 14;
export const MIN_RENKO_ATR_PERIOD = 1;
export const MAX_RENKO_BRICKS = 750000;
export const RENKO_BRICK_LIMIT_MESSAGE =
  'Renko would create too many bricks for the loaded history. Increase the brick size or reduce the date range.';
export const RENKO_ATR_LIMIT_MESSAGE =
  'ATR Renko needs enough completed bars to resolve a positive brick size.';

export const DEFAULT_RENKO_SETTINGS: RenkoSettings = {
  boxSizeMode: 'atr',
  boxSize: DEFAULT_RENKO_BRICK_SIZE,
  percent: DEFAULT_RENKO_PERCENT,
  atrPeriod: DEFAULT_RENKO_ATR_PERIOD,
  priceSource: 'every_price',
  anchorPolicy: 'first_close',
  showWicks: false,
  wickMode: 'reversal_attempt',
  includeIncompleteBrick: false,
};

export function normalizeChartType(value: unknown): ChartType {
  switch (value) {
    case 'line':
    case 'area':
    case 'bar':
    case 'baseline':
    case 'hlcArea':
    case 'heikinAshi':
    case 'renko':
      return value;
    default:
      return 'candles';
  }
}

export function normalizeRenkoBrickSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_RENKO_BRICK_SIZE;
  }

  return Math.max(MIN_RENKO_BRICK_SIZE, Number(value.toFixed(4)));
}

function normalizePositiveNumber(value: unknown, fallback: number, minimum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(minimum, Number(value.toFixed(4)));
}

function normalizePositiveInteger(value: unknown, fallback: number, minimum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(minimum, Math.round(value));
}

export function normalizeRenkoSettings(value: unknown, legacyBrickSize?: unknown): RenkoSettings {
  const legacyBoxSize = normalizeRenkoBrickSize(legacyBrickSize);
  if (typeof value !== 'object' || value === null) {
    return typeof legacyBrickSize === 'number'
      ? {
          ...DEFAULT_RENKO_SETTINGS,
          boxSizeMode: 'traditional',
          boxSize: legacyBoxSize,
        }
      : DEFAULT_RENKO_SETTINGS;
  }

  const record = value as Partial<RenkoSettings>;
  const boxSizeMode = record.boxSizeMode === 'traditional' || record.boxSizeMode === 'percent' || record.boxSizeMode === 'atr'
    ? record.boxSizeMode
    : DEFAULT_RENKO_SETTINGS.boxSizeMode;
  const priceSource: RenkoPriceSource = record.priceSource === 'high_low' || record.priceSource === 'bar_close'
    ? record.priceSource
    : DEFAULT_RENKO_SETTINGS.priceSource;
  const anchorPolicy: RenkoAnchorPolicy = record.anchorPolicy === 'rounded_to_box' ? 'rounded_to_box' : 'first_close';
  const wickMode: RenkoWickMode = record.wickMode === 'source_range' ? 'source_range' : 'reversal_attempt';

  return {
    boxSizeMode,
    boxSize: normalizePositiveNumber(record.boxSize, legacyBoxSize, MIN_RENKO_BRICK_SIZE),
    percent: normalizePositiveNumber(record.percent, DEFAULT_RENKO_PERCENT, MIN_RENKO_PERCENT),
    atrPeriod: normalizePositiveInteger(record.atrPeriod, DEFAULT_RENKO_ATR_PERIOD, MIN_RENKO_ATR_PERIOD),
    priceSource,
    anchorPolicy,
    showWicks: record.showWicks === true,
    wickMode,
    includeIncompleteBrick: record.includeIncompleteBrick === true,
  };
}

export function buildChartDisplayBars(
  rawBars: OHLCBar[],
  timeframe: WorkspaceTimeframe,
  chartType: ChartType,
  renkoBrickSize: number,
  renkoSettings?: RenkoSettings,
  weekStartsOn: Weekday = 'monday',
): OHLCBar[] {
  const aggregatedBars = aggregateBars(rawBars, timeframe, weekStartsOn);
  switch (chartType) {
    case 'heikinAshi':
      return buildHeikinAshiBars(aggregatedBars);
    case 'renko': {
      const settings = normalizeRenkoSettings(renkoSettings, renkoBrickSize);
      if (!isIntradayChartTimeframe(timeframe)) {
        return buildRenkoBars(withUnfinishedLast(aggregatedBars, rawBars), settings);
      }
      // Bricks from every price arrive ready.
      return isRenkoBarSeries(aggregatedBars)
        ? showBackendBricks(aggregatedBars, settings)
        : buildIntradayRenkoBars(aggregatedBars, settings);
    }
    default:
      return aggregatedBars;
  }
}

function buildHeikinAshiBars(bars: OHLCBar[]): OHLCBar[] {
  if (!bars.length) {
    return [];
  }

  const heikinBars: OHLCBar[] = [];

  bars.forEach((bar, index) => {
    const haClose = (bar.open + bar.high + bar.low + bar.close) / 4;
    const priorHa = heikinBars[index - 1] ?? null;
    const haOpen = priorHa ? (priorHa.open + priorHa.close) / 2 : (bar.open + bar.close) / 2;
    const haHigh = Math.max(bar.high, haOpen, haClose);
    const haLow = Math.min(bar.low, haOpen, haClose);
    heikinBars.push({
      ...bar,
      open: Number(haOpen.toFixed(6)),
      high: Number(haHigh.toFixed(6)),
      low: Number(haLow.toFixed(6)),
      close: Number(haClose.toFixed(6)),
      // UX-01: an intraday bar keeps the previous trading day's close.
      prevClose: bar.dayKey !== undefined ? bar.prevClose : priorHa?.close ?? bar.prevClose,
    });
  });

  return heikinBars;
}

/** The bar of a week or longer that today is in can still change while today can. */
function withUnfinishedLast(bars: OHLCBar[], rawBars: OHLCBar[]): OHLCBar[] {
  const last = bars[bars.length - 1];
  if (!last || last.unfinished || !rawBars[rawBars.length - 1]?.unfinished) return bars;
  return [...bars.slice(0, -1), { ...last, unfinished: true }];
}

/** Bricks of daily and longer bars. Those of a bar whose close can still change are not finished either. */
function buildRenkoBars(bars: OHLCBar[], settings: RenkoSettings): OHLCBar[] {
  if (!bars.length) {
    return [];
  }

  const finishedBars = bars.length > 1 && bars[bars.length - 1].unfinished ? bars.slice(0, -1) : bars;
  const brickSize = resolveRenkoBrickSize(finishedBars, settings);
  const bricks: OHLCBar[] = [];
  let lastBrickClose = resolveInitialAnchor(bars[0].close, brickSize, settings.anchorPolicy);
  let lastBrickDirection: RenkoBrickDirection | null = null;
  let brickSequence = 0;

  for (let sourceIndex = 1; sourceIndex < bars.length; sourceIndex += 1) {
    const bar = bars[sourceIndex];
    const nextTargets: OHLCBar[] = [];
    const sourceAnchorClose = lastBrickClose;
    const targetPrice = resolveRenkoTargetPrice(bar, lastBrickClose, settings.priceSource, brickSize);
    let delta = targetPrice - lastBrickClose;
    let sourceBrickOrdinal = 0;

    while (true) {
      const direction: RenkoBrickDirection = delta > 0 ? 'up' : 'down';
      const isReversal = lastBrickDirection !== null && direction !== lastBrickDirection;
      const threshold = isReversal ? brickSize * 2 : brickSize;
      if (Math.abs(delta) < threshold) {
        break;
      }

      if (bricks.length + nextTargets.length >= MAX_RENKO_BRICKS) {
        throw new RangeError(RENKO_BRICK_LIMIT_MESSAGE);
      }

      const directionSign = direction === 'up' ? 1 : -1;
      const nextOpen = isReversal
        ? lastBrickClose + directionSign * brickSize
        : lastBrickClose;
      const nextClose = isReversal
        ? lastBrickClose + directionSign * brickSize * 2
        : lastBrickClose + directionSign * brickSize;
      const nextSourceBrickOrdinal = sourceBrickOrdinal + 1;
      nextTargets.push(createRenkoBrick(bar, nextOpen, nextClose, ++brickSequence, {
        brickSize,
        direction,
        showWicks: settings.showWicks && nextSourceBrickOrdinal === 1,
        wickMode: settings.wickMode,
        isComplete: !bar.unfinished,
        sourceBrickOrdinal: nextSourceBrickOrdinal,
        sourceAnchorClose,
        priorBrickDirection: lastBrickDirection,
      }));
      sourceBrickOrdinal = nextSourceBrickOrdinal;
      lastBrickClose = nextClose;
      lastBrickDirection = direction;
      delta = targetPrice - lastBrickClose;
    }

    if (nextTargets.length > 0) {
      const volumePerBrick = bar.volume / nextTargets.length;
      nextTargets.forEach((brick, index) => {
        const previousClose = previousCloseOfBrick(bar, bricks, bars[0]);
        bricks.push({
          ...brick,
          timestamp: bar.timestamp + index,
          volume: volumePerBrick,
          prevClose: previousClose,
        });
      });
    }

    if (settings.includeIncompleteBrick && sourceIndex === bars.length - 1) {
      const incompleteMove = bar.close - lastBrickClose;
      if (incompleteMove !== 0 && Math.abs(incompleteMove) < brickSize) {
        if (bricks.length >= MAX_RENKO_BRICKS) {
          throw new RangeError(RENKO_BRICK_LIMIT_MESSAGE);
        }

        const direction: RenkoBrickDirection = incompleteMove > 0 ? 'up' : 'down';
        const previousClose = previousCloseOfBrick(bar, bricks, bars[0]);
        bricks.push({
          ...createRenkoBrick(bar, lastBrickClose, bar.close, ++brickSequence, {
            brickSize,
            direction,
            showWicks: settings.showWicks && sourceBrickOrdinal === 0,
            wickMode: settings.wickMode,
            isComplete: false,
            sourceBrickOrdinal: sourceBrickOrdinal + 1,
            sourceAnchorClose,
            priorBrickDirection: lastBrickDirection,
          }),
          timestamp: bar.timestamp + brickSequence,
          prevClose: previousClose,
        });
      }
    }
  }

  return bricks;
}

/** Where the bricks stand: the last one closed at `level` box sizes. */
interface RenkoPlace {
  level: number;
  direction: RenkoBrickDirection | null;
}

/** A price like 0.15 is a little less than three times 0.05 for the computer. */
const RENKO_TOLERANCE = 1e-7;

function nearestRenkoLevel(price: number, boxSize: number): number {
  return Math.floor(price / boxSize + 0.5 + RENKO_TOLERANCE);
}

/** Moves the place with a price. Returns how many bricks that makes: a turn needs two box sizes and is one brick. */
function moveRenkoPlace(place: RenkoPlace, price: number, boxSize: number): number {
  const away = price / boxSize - place.level;
  const direction: RenkoBrickDirection = away > 0 ? 'up' : 'down';
  const isTurn = place.direction !== null && place.direction !== direction;
  const sizes = Math.floor(Math.abs(away) + RENKO_TOLERANCE);
  if (sizes < (isTurn ? 2 : 1)) return 0;
  place.level += direction === 'up' ? sizes : -sizes;
  place.direction = direction;
  return isTurn ? sizes - 1 : sizes;
}

/** Every place where the bricks can stand right after a price. */
function renkoPlacesAfter(price: number, boxSize: number): RenkoPlace[] {
  const below = Math.floor(price / boxSize);
  const places: RenkoPlace[] = [];
  for (let level = below - 1; level <= below + 2; level += 1) {
    const away = price / boxSize - level;
    if (away > -1 && away < 1) places.push({ level, direction: null });
    if (away > -2 && away < 1) places.push({ level, direction: 'up' });
    if (away > -1 && away < 2) places.push({ level, direction: 'down' });
  }
  return places;
}

/** The sum of the true ranges of bars. The gap before a day is no range of it. */
function sumOfRanges(bars: readonly OHLCBar[]): number {
  let sum = 0;
  bars.forEach((bar, index) => {
    const before = index > 0 && bars[index - 1].dayKey === bar.dayKey ? bars[index - 1].close : bar.close;
    sum += Math.max(bar.high, before) - Math.min(bar.low, before);
  });
  return sum;
}

/** The mean range of the first bars of a symbol, for its first day: the length of the ATR, or as many as have a range. */
function firstMeanRange(bars: readonly OHLCBar[], length: number): number | null {
  for (let count = length; count <= bars.length; count += length) {
    const sum = sumOfRanges(bars.slice(0, count));
    if (sum > 0) return sum / count;
  }
  return null;
}

interface RenkoDay {
  bars: OHLCBar[];
  boxSize: number;
}

/** How many of the first loaded days have no certain size while older bars are not loaded. */
function daysWithoutSize({ boxSizeMode }: RenkoSettings): number {
  // The day before the first loaded one is not known, and the first one may be loaded in part.
  return { traditional: 0, percent: 1, atr: 2 }[boxSizeMode];
}

/**
 * The trading days with the box size of each, from the day before it: the part of its last close, or its mean range.
 * A day without any move says nothing, so the one before it counts. Days whose size is not known are left out.
 */
function renkoDays(bars: OHLCBar[], settings: RenkoSettings, hasOlder: boolean): RenkoDay[] {
  const days: OHLCBar[][] = [];
  bars.forEach((bar) => {
    const day = days[days.length - 1];
    if (day && day[0].dayKey === bar.dayKey) day.push(bar);
    else days.push([bar]);
  });
  if (settings.boxSizeMode === 'traditional') return days.map((day) => ({ bars: day, boxSize: settings.boxSize }));

  const isAtr = settings.boxSizeMode === 'atr';
  const finished = bars[bars.length - 1]?.unfinished ? bars.slice(0, -1) : bars;
  // Without enough days for a certain size, the first loaded bars must do until older ones are loaded.
  const isCertain = hasOlder && days.length > daysWithoutSize(settings);
  const sized: RenkoDay[] = [];
  let before: number | null = null;
  days.forEach((day, index) => {
    if (index > 0) {
      const last = days[index - 1];
      const isWhole = !isCertain || index > 1;
      const value = isAtr ? sumOfRanges(last) / last.length : last[last.length - 1].close;
      if (value > 0 && (isWhole || !isAtr)) before = value;
    }
    const value = before ?? (isCertain ? null : isAtr ? firstMeanRange(finished, settings.atrPeriod) : day[0].close);
    if (value === null) return;
    const boxSize = isAtr ? value : value * (settings.percent / 100);
    sized.push({ bars: day, boxSize: Math.max(MIN_RENKO_BRICK_SIZE, Number(boxSize.toPrecision(4))) });
  });
  if (sized.length > 0 || days.length === 0) return sized;
  if (isCertain) return renkoDays(bars, settings, false);
  throw new RangeError(RENKO_ATR_LIMIT_MESSAGE);
}

/**
 * True when the size of the bricks can still change with older bars: a chart that makes them from its own bars has too
 * few days for the percentage of a close or the ATR.
 */
export function renkoNeedsOlderBars(bars: readonly OHLCBar[], settings: RenkoSettings): boolean {
  const first = bars[0];
  if (!first?.olderBarsNotLoaded || isRenkoBarSeries(bars)) return false;
  let days = 1;
  let from = 0;
  while (days <= daysWithoutSize(settings)) {
    // The first bar of the next day. The bars are in the order of time.
    let [low, high] = [from, bars.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((bars[middle].dayKey ?? 0) > (bars[from].dayKey ?? 0)) high = middle;
      else low = middle + 1;
    }
    if (low >= bars.length) return true;
    from = low;
    days += 1;
  }
  return false;
}

/**
 * Bricks of an intraday chart from its bars, by the rule of the backend (`intraday_renko.rs`): at multiples of their
 * size, with one size for a trading day, from finished bars, and going on from day to day. The bar that still
 * changes gives unfinished bricks.
 *
 * Bars that are older than the loaded ones could end anywhere. All places where they can end are followed until they
 * have led to one. Bricks before that are not shown, because they could change when older bars are loaded.
 */
function buildIntradayRenkoBars(bars: OHLCBar[], settings: RenkoSettings): OHLCBar[] {
  const last = bars[bars.length - 1];
  const isOpen = last?.unfinished === true;
  if (!last || (isOpen && bars.length === 1)) return [];
  const hasOlder = bars[0].olderBarsNotLoaded === true;
  const days = renkoDays(bars, settings, hasOlder);

  const bricks: OHLCBar[] = [];
  let shownFrom = 0;
  let { boxSize } = days[0];
  const firstBar = days[0].bars[0];
  const place: RenkoPlace = { level: nearestRenkoLevel(firstBar.close, boxSize), direction: null };
  let otherPlaces = hasOlder
    ? (settings.priceSource === 'high_low' ? [firstBar.high, firstBar.low] : [firstBar.close])
      .flatMap((price) => renkoPlacesAfter(price, boxSize))
    : [];

  const priceOf = (bar: OHLCBar, from: RenkoPlace) => (settings.priceSource === 'high_low'
    ? resolveRenkoTargetPrice(bar, from.level * boxSize, 'high_low', boxSize)
    : bar.close);
  const addBricks = (bar: OHLCBar, isComplete: boolean) => {
    const priorBrickDirection = place.direction;
    const sourceAnchorClose = place.level * boxSize;
    const count = moveRenkoPlace(place, priceOf(bar, place), boxSize);
    if (bricks.length + count > MAX_RENKO_BRICKS) throw new RangeError(RENKO_BRICK_LIMIT_MESSAGE);
    const direction = place.direction ?? 'up';
    const step = direction === 'up' ? 1 : -1;
    for (let index = 0; index < count; index += 1) {
      const level = place.level - (count - 1 - index) * step;
      bricks.push({
        ...createRenkoBrick(bar, (level - step) * boxSize, level * boxSize, 0, {
          brickSize: boxSize,
          direction,
          showWicks: settings.showWicks && index === 0,
          wickMode: settings.wickMode,
          isComplete,
          sourceBrickOrdinal: index + 1,
          sourceAnchorClose,
          priorBrickDirection,
        }),
        timestamp: bar.timestamp + index,
        volume: bar.volume / count,
      });
    }
    return { count, sourceAnchorClose, priorBrickDirection };
  };

  let ofLast: ReturnType<typeof addBricks> | null = null;
  for (const day of days) {
    if (day.boxSize !== boxSize) {
      const [from, to] = [boxSize, day.boxSize];
      [place, ...otherPlaces].forEach((one) => { one.level = nearestRenkoLevel(one.level * from, to); });
      boxSize = to;
    }
    for (const bar of day.bars) {
      if (bar === last && isOpen) {
        ofLast = addBricks(bar, false);
        break;
      }
      if (bar === firstBar) continue;
      if (otherPlaces.length > 0) otherPlaces.forEach((one) => moveRenkoPlace(one, priceOf(bar, one), boxSize));
      addBricks(bar, true);
      if (otherPlaces.length > 0
        && otherPlaces.every((one) => one.level === place.level && one.direction === place.direction)) {
        otherPlaces = [];
        shownFrom = bricks.length;
      }
    }
  }

  if (settings.includeIncompleteBrick) {
    const open = place.level * boxSize;
    if (Math.abs(last.close - open) > boxSize * RENKO_TOLERANCE) {
      const ordinal = (ofLast?.count ?? 0) + 1;
      bricks.push({
        ...createRenkoBrick(last, open, last.close, 0, {
          brickSize: boxSize,
          direction: last.close > open ? 'up' : 'down',
          showWicks: settings.showWicks && ordinal === 1,
          wickMode: settings.wickMode,
          isComplete: false,
          sourceBrickOrdinal: ordinal,
          sourceAnchorClose: open,
          priorBrickDirection: place.direction,
        }),
        // Behind all bricks of the bar.
        timestamp: last.timestamp + ordinal,
      });
    }
  }
  return shownFrom > 0 ? bricks.slice(shownFrom) : bricks;
}

/** The bricks of the backend, which have all their wicks, as the settings of the chart show them. */
function showBackendBricks(bricks: OHLCBar[], settings: RenkoSettings): OHLCBar[] {
  const shown: OHLCBar[] = [];
  bricks.forEach((brick, index) => {
    if (brick.renkoComplete === false && (!settings.includeIncompleteBrick || brick.close === brick.open)) return;
    const [bodyLow, bodyHigh] = brick.open < brick.close ? [brick.open, brick.close] : [brick.close, brick.open];
    let { high, low } = brick;
    // A wick is on the side that the price turned away from.
    const lastClose = bricks[index - 1]?.close ?? brick.open;
    const size = brick.renkoBoxSize ?? bodyHigh - bodyLow;
    const least = settings.wickMode === 'reversal_attempt' ? size * (1 - RENKO_TOLERANCE) : 0;
    const isUp = brick.renkoDirection === 'up';
    if (!isUp || !settings.showWicks || !(lastClose - low > least)) low = bodyLow;
    if (isUp || !settings.showWicks || !(high - lastClose > least)) high = bodyHigh;
    shown.push(high === brick.high && low === brick.low ? brick : { ...brick, high, low });
  });
  return shown;
}

/** UX-01: a brick is compared with the brick before it, and on an intraday chart with the previous trading day's close. */
function previousCloseOfBrick(source: OHLCBar, bricks: OHLCBar[], firstBar: OHLCBar): number | undefined {
  if (source.dayKey !== undefined) return source.prevClose;
  return bricks[bricks.length - 1]?.close ?? firstBar.prevClose;
}

function resolveRenkoBrickSize(bars: OHLCBar[], settings: RenkoSettings): number {
  if (settings.boxSizeMode === 'traditional') {
    return normalizePositiveNumber(settings.boxSize, DEFAULT_RENKO_BRICK_SIZE, MIN_RENKO_BRICK_SIZE);
  }

  if (settings.boxSizeMode === 'percent') {
    const boxSize = bars[0].close * (settings.percent / 100);
    if (!Number.isFinite(boxSize) || boxSize <= 0) {
      throw new RangeError(RENKO_BRICK_LIMIT_MESSAGE);
    }
    return Math.max(MIN_RENKO_BRICK_SIZE, Number(boxSize.toFixed(4)));
  }

  return resolveRenkoAtrBrickSize(bars, settings.atrPeriod);
}

function resolveRenkoAtrBrickSize(bars: OHLCBar[], atrPeriod: number): number {
  const period = normalizePositiveInteger(atrPeriod, DEFAULT_RENKO_ATR_PERIOD, MIN_RENKO_ATR_PERIOD);
  const atrValues = calculateAtr(bars, period);
  for (let index = atrValues.length - 1; index >= 0; index -= 1) {
    const boxSize = atrValues[index];
    if (boxSize === null) {
      continue;
    }
    if (!Number.isFinite(boxSize) || boxSize <= 0) {
      throw new RangeError(RENKO_ATR_LIMIT_MESSAGE);
    }
    return Math.max(MIN_RENKO_BRICK_SIZE, Number(boxSize.toFixed(4)));
  }

  throw new RangeError(RENKO_ATR_LIMIT_MESSAGE);
}

function calculateAtr(bars: OHLCBar[], period: number): Array<number | null> {
  if (bars.length < period) {
    return new Array(bars.length).fill(null);
  }

  const trueRanges = bars.map((bar, index) => {
    if (index === 0) {
      return bar.high - bar.low;
    }
    const previousClose = bars[index - 1].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    );
  });
  const atrValues: Array<number | null> = new Array(bars.length).fill(null);
  let sumTrueRange = 0;
  for (let index = 0; index < period; index += 1) {
    sumTrueRange += trueRanges[index] ?? 0;
  }

  let currentAtr = sumTrueRange / period;
  atrValues[period - 1] = currentAtr;
  for (let index = period; index < bars.length; index += 1) {
    currentAtr = (currentAtr * (period - 1) + (trueRanges[index] ?? 0)) / period;
    atrValues[index] = currentAtr;
  }

  return atrValues;
}

function resolveInitialAnchor(firstClose: number, boxSize: number, anchorPolicy: RenkoAnchorPolicy): number {
  if (anchorPolicy === 'rounded_to_box') {
    return Math.round(firstClose / boxSize) * boxSize;
  }

  return firstClose;
}

function resolveRenkoTargetPrice(
  bar: OHLCBar,
  anchorClose: number,
  priceSource: RenkoPriceSource,
  brickSize: number,
): number {
  if (priceSource !== 'high_low') {
    return bar.close;
  }

  const upMove = bar.high - anchorClose;
  const downMove = anchorClose - bar.low;
  const upCrossed = upMove >= brickSize;
  const downCrossed = downMove >= brickSize;

  if (upCrossed && downCrossed) {
    if (bar.close > anchorClose) {
      return bar.high;
    }
    if (bar.close < anchorClose) {
      return bar.low;
    }
    return upMove >= downMove ? bar.high : bar.low;
  }

  if (upCrossed) {
    return bar.high;
  }
  if (downCrossed) {
    return bar.low;
  }

  return Math.abs(upMove) >= Math.abs(downMove) ? bar.high : bar.low;
}

function createRenkoBrick(
  sourceBar: OHLCBar,
  open: number,
  close: number,
  sequence: number,
  options: {
    brickSize: number;
    direction: RenkoBrickDirection;
    showWicks: boolean;
    wickMode: RenkoWickMode;
    isComplete: boolean;
    sourceBrickOrdinal: number;
    sourceAnchorClose: number;
    priorBrickDirection: RenkoBrickDirection | null;
  },
): OHLCBar {
  const bodyHigh = Math.max(open, close);
  const bodyLow = Math.min(open, close);
  const shouldDrawSourceRangeWick = options.wickMode === 'source_range';
  const shouldDrawReversalAttemptWick = options.wickMode === 'reversal_attempt' && options.priorBrickDirection !== null;
  const high = options.showWicks
    && options.direction === 'down'
    && sourceBar.high > options.sourceAnchorClose
    && (shouldDrawSourceRangeWick || (shouldDrawReversalAttemptWick && sourceBar.high >= options.sourceAnchorClose + options.brickSize))
    ? Math.max(bodyHigh, sourceBar.high)
    : bodyHigh;
  const low = options.showWicks
    && options.direction === 'up'
    && sourceBar.low < options.sourceAnchorClose
    && (shouldDrawSourceRangeWick || (shouldDrawReversalAttemptWick && sourceBar.low <= options.sourceAnchorClose - options.brickSize))
    ? Math.min(bodyLow, sourceBar.low)
    : bodyLow;
  return {
    date: sourceBar.date,
    timestamp: sourceBar.timestamp + sequence,
    open: Number(open.toFixed(6)),
    high: Number(high.toFixed(6)),
    low: Number(low.toFixed(6)),
    close: Number(close.toFixed(6)),
    volume: sourceBar.volume,
    ...(sourceBar.volumeFrom !== undefined ? { volumeFrom: sourceBar.volumeFrom } : {}),
    prevClose: sourceBar.prevClose,
    ...(sourceBar.prevCloseDay !== undefined ? { prevCloseDay: sourceBar.prevCloseDay } : {}),
    renkoDirection: options.direction,
    renkoBoxSize: options.brickSize,
    renkoComplete: options.isComplete,
    renkoSourceClose: sourceBar.close,
    renkoSourceHigh: sourceBar.high,
    renkoSourceLow: sourceBar.low,
    renkoSourceTimestamp: sourceBar.timestamp,
    renkoBrickOrdinal: options.sourceBrickOrdinal,
  };
}
