import {
  resolveMeasuredMoveTarget,
  resolvePatternTriggers,
  shouldDrawPatternZone,
  type PatternLevelInput,
  type PatternTrigger,
} from '@/features/chartPatterns/overlayLevels';
import {
  DARK_PATTERN_CARD_PALETTE,
  type PatternOverlayPalette,
} from '@/features/chartPatterns/overlayPalette';
import type {
  ChartPatternLifecycleStage,
} from '@/features/chartPatterns/types';
import type { EodBar, ScannerDirection, ScannerResult } from '@/features/scanner/types';

export const MINI_CHART_DEFAULT_WIDTH = 280;
export const MINI_CHART_DEFAULT_HEIGHT = 132;
export const MINI_CHART_MAX_BARS = 140;
export const MINI_CHART_DEFAULT_BARS = 80;
export const MINI_CHART_MIN_BARS = 24;
export const SHARED_BAR_CACHE_MAX_ENTRIES = 64;

const PADDING = {
  top: 10,
  right: 8,
  bottom: 10,
  left: 8,
} as const;

export interface MiniCardLifecycleStyle {
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
  zoneFill: string;
  zoneFillOpacity: number;
  isDeveloping: boolean;
  isTerminal: boolean;
}

export interface MiniChartCandle {
  index: number;
  date: string;
  x: number;
  wickTop: number;
  wickBottom: number;
  bodyTop: number;
  bodyHeight: number;
  bodyWidth: number;
  bullish: boolean;
}

export interface MiniChartZone {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  stroke: string;
  strokeDasharray?: string;
  fillOpacity: number;
}

export interface MiniChartTrendLine {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
}

export interface MiniChartHorizontalLevel {
  id: string;
  label: string;
  price: number;
  y: number;
  stroke: string;
  strokeDasharray?: string;
}

export interface MiniChartPivotDot {
  id: string;
  cx: number;
  cy: number;
  label: string;
  color: string;
  isBreakout: boolean;
}

export interface MiniChartCardScene {
  width: number;
  height: number;
  barCount: number;
  candles: MiniChartCandle[];
  zones: MiniChartZone[];
  trendLines: MiniChartTrendLine[];
  levels: MiniChartHorizontalLevel[];
  pivotDots: MiniChartPivotDot[];
  dateRange: {
    startDate: string;
    endDate: string;
  };
  priceRange: {
    min: number;
    max: number;
    lastClose: number;
  };
  style: MiniCardLifecycleStyle;
}

export interface PaginatedPatternResults<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

export function resolveMiniCardLifecycleStyle(
  direction: ScannerDirection | undefined,
  stage: ChartPatternLifecycleStage | undefined,
  // OV-2: theme-aware colours; the default is the unchanged dark-theme card palette.
  palette: Readonly<PatternOverlayPalette> = DARK_PATTERN_CARD_PALETTE,
): MiniCardLifecycleStyle {
  const directionColor =
    direction === 'bullish'
      ? palette.bullish
      : direction === 'bearish'
        ? palette.bearish
        : palette.neutral;

  if (stage === 'target-reached') {
    return {
      stroke: palette.targetReached,
      strokeWidth: 1.2,
      zoneFill: palette.targetReached,
      zoneFillOpacity: 0.1,
      isDeveloping: false,
      isTerminal: true,
    };
  }

  if (stage === 'failed') {
    return {
      stroke: palette.failed,
      strokeWidth: 1.2,
      strokeDasharray: '2,2',
      zoneFill: palette.failed,
      zoneFillOpacity: 0.1,
      isDeveloping: false,
      isTerminal: true,
    };
  }

  if (stage === 'expired') {
    return {
      stroke: palette.expired,
      strokeWidth: 1.2,
      strokeDasharray: '2,2',
      zoneFill: palette.expired,
      zoneFillOpacity: 0.08,
      isDeveloping: false,
      isTerminal: true,
    };
  }

  if (stage === 'developing' || stage === 'near-breakout') {
    return {
      stroke: directionColor,
      strokeWidth: 1.4,
      strokeDasharray: '4,3',
      zoneFill: directionColor,
      zoneFillOpacity: 0.12,
      isDeveloping: true,
      isTerminal: false,
    };
  }

  return {
    stroke: directionColor,
    strokeWidth: 1.5,
    zoneFill: directionColor,
    zoneFillOpacity: 0.16,
    isDeveloping: false,
    isTerminal: false,
  };
}

/**
 * Slice B: how much context surrounds the pattern. Omitted values keep the card's window
 * (12 bars each side of a dated pattern; 10 after and 80 in all for an undated one).
 */
export interface MiniChartWindowOptions {
  padBefore?: number;
  padAfter?: number;
  fallbackBars?: number;
}

export function sliceMiniChartBars(
  bars: readonly EodBar[],
  result: ScannerResult,
  maxBars = MINI_CHART_MAX_BARS,
  windowOptions: MiniChartWindowOptions = {},
): { bars: readonly EodBar[]; startIndex: number; endIndex: number } {
  if (bars.length === 0) {
    return { bars: [], startIndex: 0, endIndex: -1 };
  }

  const effectiveMax = Math.max(MINI_CHART_MIN_BARS, maxBars);
  const pattern = result.chartPattern;
  const targetEndDate = pattern?.patternEndDate || result.date;
  const endMatchIdx = findNearestIndexOnOrBefore(bars, targetEndDate);
  const anchorEndIdx = endMatchIdx >= 0 ? endMatchIdx : bars.length - 1;

  const inferredStartDate = resolvePatternStartDate(result);
  const startMatchIdx = inferredStartDate ? findNearestIndexOnOrBefore(bars, inferredStartDate) : -1;

  let windowStart: number;
  let windowEnd: number;

  if (startMatchIdx >= 0 && startMatchIdx <= anchorEndIdx) {
    windowEnd = Math.min(bars.length - 1, anchorEndIdx + (windowOptions.padAfter ?? 12));
    windowStart = Math.max(0, startMatchIdx - (windowOptions.padBefore ?? 12));
    if (windowEnd - windowStart + 1 < MINI_CHART_MIN_BARS) {
      windowStart = Math.max(0, windowEnd - MINI_CHART_MIN_BARS + 1);
    }
    if (windowEnd - windowStart + 1 > effectiveMax) {
      windowStart = Math.max(0, windowEnd - effectiveMax + 1);
    }
  } else {
    windowEnd = Math.min(bars.length - 1, anchorEndIdx + (windowOptions.padAfter ?? 10));
    const fallbackBars = windowOptions.fallbackBars ?? MINI_CHART_DEFAULT_BARS;
    windowStart = Math.max(0, windowEnd - Math.min(effectiveMax, fallbackBars) + 1);
  }

  return {
    bars: bars.slice(windowStart, windowEnd + 1),
    startIndex: windowStart,
    endIndex: windowEnd,
  };
}

export function buildMiniChartCardScene(
  allBars: readonly EodBar[],
  result: ScannerResult,
  options?: {
    width?: number;
    height?: number;
    maxBars?: number;
    palette?: Readonly<PatternOverlayPalette>;
  } & MiniChartWindowOptions,
): MiniChartCardScene | null {
  const palette = options?.palette ?? DARK_PATTERN_CARD_PALETTE;
  if (allBars.length === 0) return null;

  const width = options?.width ?? MINI_CHART_DEFAULT_WIDTH;
  const height = options?.height ?? MINI_CHART_DEFAULT_HEIGHT;
  const { bars } = sliceMiniChartBars(allBars, result, options?.maxBars ?? MINI_CHART_MAX_BARS, {
    padBefore: options?.padBefore,
    padAfter: options?.padAfter,
    fallbackBars: options?.fallbackBars,
  });
  if (bars.length === 0) return null;

  const plotLeft = PADDING.left;
  const plotRight = width - PADDING.right;
  const plotTop = PADDING.top;
  const plotBottom = height - PADDING.bottom;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, plotBottom - plotTop);

  let barMin = Number.POSITIVE_INFINITY;
  let barMax = Number.NEGATIVE_INFINITY;
  for (const bar of bars) {
    if (Number.isFinite(bar.low) && bar.low < barMin) barMin = bar.low;
    if (Number.isFinite(bar.high) && bar.high > barMax) barMax = bar.high;
  }
  if (!Number.isFinite(barMin) || !Number.isFinite(barMax)) return null;

  const rawBarSpan = Math.max(barMax - barMin, barMax * 0.01, 1e-4);
  const clampLow = barMin - rawBarSpan * 0.6;
  const clampHigh = barMax + rawBarSpan * 0.6;

  let domainMin = barMin;
  let domainMax = barMax;
  const expandDomain = (value: number | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    if (value < clampLow || value > clampHigh) return;
    if (value < domainMin) domainMin = value;
    if (value > domainMax) domainMax = value;
  };

  const pattern = result.chartPattern;
  const geometry = pattern?.geometry;

  // OV-1: forming / near-breakout cards show their trigger(s) and, when the pattern has no
  // target of its own, a measured-move target. Display only; same rules as the chart.
  const stage = pattern?.lifecycle?.stage;
  const isDevelopingStage = stage === 'developing' || stage === 'near-breakout';
  const ownTargetPrice = pattern?.targetPrice ?? geometry?.targetProjection?.targetPrice;
  let developingTriggers: PatternTrigger[] = [];
  let measuredTarget: number | null = null;
  if (pattern && isDevelopingStage) {
    const levelInput: PatternLevelInput = {
      direction: result.direction,
      breakoutLevel: pattern.breakoutLevel,
      necklineLevel: pattern.necklineLevel,
      resistanceLevel: pattern.resistanceLevel,
      supportLevel: pattern.supportLevel,
      geometry,
      indexOf: (date) => findNearestIndexOnOrBefore(allBars, date),
      atIndex: Math.max(0, findNearestIndexOnOrBefore(allBars, result.date)),
    };
    developingTriggers = resolvePatternTriggers(levelInput);
    if (!(typeof ownTargetPrice === 'number' && Number.isFinite(ownTargetPrice))) {
      measuredTarget = resolveMeasuredMoveTarget(levelInput);
    }
  }
  developingTriggers.forEach((trigger) => expandDomain(trigger.price));
  expandDomain(measuredTarget ?? undefined);

  expandDomain(pattern?.breakoutLevel);
  expandDomain(pattern?.supportLevel);
  expandDomain(pattern?.resistanceLevel);
  expandDomain(pattern?.necklineLevel);
  expandDomain(pattern?.targetPrice ?? geometry?.targetProjection?.targetPrice);
  expandDomain(pattern?.stopLossPrice ?? geometry?.targetProjection?.stopLossPrice);
  geometry?.trendLines?.forEach((line) => {
    expandDomain(line.start.price);
    expandDomain(line.end.price);
  });
  geometry?.zones?.forEach((zone) => {
    expandDomain(zone.low);
    expandDomain(zone.high);
  });

  const domainSpan = Math.max(domainMax - domainMin, domainMax * 0.01, 1e-4);
  const padPrice = domainSpan * 0.06;
  const minPrice = domainMin - padPrice;
  const maxPrice = domainMax + padPrice;
  const priceSpan = Math.max(maxPrice - minPrice, 1e-4);

  const stepX = bars.length > 1 ? plotWidth / bars.length : plotWidth;
  const toX = (idx: number): number =>
    roundCoord(plotLeft + (idx + 0.5) * stepX);
  const toY = (price: number): number =>
    roundCoord(plotTop + ((maxPrice - price) / priceSpan) * plotHeight);

  const bodyWidth = roundCoord(Math.max(1.2, Math.min(5.5, stepX * 0.64)));

  const candles: MiniChartCandle[] = bars.map((bar, index) => {
    const x = toX(index);
    const wickTop = toY(bar.high);
    const wickBottom = toY(bar.low);
    const openY = toY(bar.open);
    const closeY = toY(bar.close);
    const bodyTop = Math.min(openY, closeY);
    const bodyHeight = roundCoord(Math.max(1, Math.abs(closeY - openY)));
    return {
      index,
      date: bar.date,
      x,
      wickTop,
      wickBottom,
      bodyTop,
      bodyHeight,
      bodyWidth,
      bullish: bar.close >= bar.open,
    };
  });

  const style = resolveMiniCardLifecycleStyle(result.direction, pattern?.lifecycle?.stage, palette);

  const zones: MiniChartZone[] = [];
  if (geometry?.zones) {
    for (const zone of geometry.zones) {
      if (!Number.isFinite(zone.low) || !Number.isFinite(zone.high)) continue;
      // OV-1: a flat base box contradicts sloped boundaries, so it is not drawn for them.
      if (!shouldDrawPatternZone(zone, geometry)) continue;
      const startIdx = findClampedDateIndex(bars, zone.startDate);
      const endIdx = findClampedDateIndex(bars, zone.endDate);
      if (startIdx < 0 || endIdx < 0) continue;
      const x1 = toX(Math.min(startIdx, endIdx)) - stepX * 0.4;
      const x2 = toX(Math.max(startIdx, endIdx)) + stepX * 0.4;
      const yTop = clampCoord(toY(Math.max(zone.low, zone.high)), plotTop, plotBottom);
      const yBot = clampCoord(toY(Math.min(zone.low, zone.high)), plotTop, plotBottom);
      zones.push({
        id: zone.id,
        x: roundCoord(clampCoord(x1, plotLeft, plotRight)),
        y: roundCoord(yTop),
        width: roundCoord(Math.max(2, clampCoord(x2, plotLeft, plotRight) - clampCoord(x1, plotLeft, plotRight))),
        height: roundCoord(Math.max(2, yBot - yTop)),
        fill: style.zoneFill,
        stroke: style.stroke,
        ...(style.strokeDasharray ? { strokeDasharray: style.strokeDasharray } : {}),
        fillOpacity: style.zoneFillOpacity,
      });
    }
  }

  const trendLines: MiniChartTrendLine[] = [];
  if (geometry?.trendLines) {
    for (const line of geometry.trendLines) {
      if (!Number.isFinite(line.start.price) || !Number.isFinite(line.end.price)) continue;
      const startIdx = findClampedDateIndex(bars, line.start.date);
      const endIdx = findClampedDateIndex(bars, line.end.date);
      if (startIdx < 0 || endIdx < 0) continue;
      const isSecondary = line.role === 'neckline' || line.role === 'midline';
      const dash = style.strokeDasharray ?? (isSecondary ? '3,2' : undefined);
      trendLines.push({
        id: line.id,
        x1: toX(startIdx),
        y1: clampCoord(toY(line.start.price), plotTop, plotBottom),
        x2: line.extendRight ? roundCoord(plotRight) : toX(endIdx),
        y2: clampCoord(toY(line.end.price), plotTop, plotBottom),
        stroke: style.stroke,
        strokeWidth: style.strokeWidth,
        ...(dash ? { strokeDasharray: dash } : {}),
      });
    }
  }

  const levels: MiniChartHorizontalLevel[] = [];
  const pushLevel = (
    id: string,
    label: string,
    price: number | undefined,
    stroke: string,
    dash?: string,
  ) => {
    if (typeof price !== 'number' || !Number.isFinite(price)) return;
    if (price < minPrice || price > maxPrice) return;
    const y = toY(price);
    if (levels.some((existing) => Math.abs(existing.y - y) < 4)) return;
    levels.push({
      id,
      label,
      price,
      y,
      stroke,
      ...(dash ? { strokeDasharray: dash } : {}),
    });
  };

  if (developingTriggers.length > 0) {
    developingTriggers.forEach((trigger) => {
      const twoSided = developingTriggers.length > 1;
      pushLevel(
        twoSided ? `breakout-${trigger.side}` : 'breakout',
        twoSided ? (trigger.side === 'up' ? 'BO↑' : 'BO↓') : 'BO',
        trigger.price,
        style.stroke,
        '4,3',
      );
    });
  } else {
    pushLevel('breakout', 'BO', pattern?.breakoutLevel, style.stroke, style.isDeveloping ? '4,3' : '3,2');
  }
  if (trendLines.length === 0) {
    pushLevel('resistance', 'R', pattern?.resistanceLevel, style.stroke, '3,2');
    pushLevel('support', 'S', pattern?.supportLevel, style.stroke, '3,2');
    pushLevel('neckline', 'NL', pattern?.necklineLevel, style.stroke, '3,2');
  }
  const targetPrice = pattern?.targetPrice ?? geometry?.targetProjection?.targetPrice;
  const stopPrice = pattern?.stopLossPrice ?? geometry?.targetProjection?.stopLossPrice;
  if (!style.isTerminal) {
    pushLevel('target', 'T', targetPrice ?? measuredTarget ?? undefined, palette.target, '2,2');
    pushLevel('stop', 'SL', stopPrice, palette.stop, '2,2');
  }

  const pivotDots: MiniChartPivotDot[] = [];
  if (geometry?.pivotMarkers) {
    for (const marker of geometry.pivotMarkers) {
      const isBreakout = marker.role === 'breakout';
      if (isBreakout && style.isDeveloping) continue;
      if (!Number.isFinite(marker.price)) continue;
      const idx = findExactOrNearestIndex(bars, marker.date);
      if (idx < 0) continue;
      pivotDots.push({
        id: marker.id,
        cx: toX(idx),
        cy: clampCoord(toY(marker.price), plotTop, plotBottom),
        label: marker.label,
        color: isBreakout ? palette.breakoutAccent : style.stroke,
        isBreakout,
      });
    }
  }

  return {
    width,
    height,
    barCount: bars.length,
    candles,
    zones,
    trendLines,
    levels,
    pivotDots,
    dateRange: {
      startDate: bars[0]!.date,
      endDate: bars[bars.length - 1]!.date,
    },
    priceRange: {
      min: minPrice,
      max: maxPrice,
      lastClose: bars[bars.length - 1]!.close,
    },
    style,
  };
}

export function paginatePatternResults<T>(
  results: readonly T[],
  requestedPage: number,
  pageSize: number,
): PaginatedPatternResults<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalItems = results.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const page = Math.min(totalPages, Math.max(1, Math.floor(requestedPage || 1)));
  const startIndex = totalItems === 0 ? 0 : (page - 1) * safePageSize;
  const endIndex = Math.min(totalItems, startIndex + safePageSize);
  return {
    items: results.slice(startIndex, endIndex),
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
  };
}

export function mergeBoundedBarCache(
  current: ReadonlyMap<string, EodBar[]>,
  additions: ReadonlyMap<string, EodBar[]>,
  maxEntries = SHARED_BAR_CACHE_MAX_ENTRIES,
): Map<string, EodBar[]> {
  const next = new Map<string, EodBar[]>(current);
  additions.forEach((bars, key) => {
    if (next.has(key)) {
      next.delete(key);
    }
    next.set(key, bars);
  });
  const limit = Math.max(1, Math.floor(maxEntries));
  while (next.size > limit) {
    const oldestKey = next.keys().next().value;
    if (oldestKey === undefined) break;
    next.delete(oldestKey);
  }
  return next;
}

function resolvePatternStartDate(result: ScannerResult): string | null {
  const pattern = result.chartPattern;
  if (!pattern) return null;
  if (pattern.patternStartDate) return pattern.patternStartDate;
  const dates: string[] = [];
  pattern.geometry?.trendLines?.forEach((line) => {
    if (line.start.date) dates.push(line.start.date);
    if (line.end.date) dates.push(line.end.date);
  });
  pattern.geometry?.zones?.forEach((zone) => {
    if (zone.startDate) dates.push(zone.startDate);
  });
  pattern.geometry?.pivotMarkers?.forEach((marker) => {
    if (marker.date) dates.push(marker.date);
  });
  if (dates.length === 0) return null;
  dates.sort();
  return dates[0] ?? null;
}

function findNearestIndexOnOrBefore(bars: readonly EodBar[], date: string): number {
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    if (bars[i]!.date <= date) return i;
  }
  return -1;
}

function findClampedDateIndex(bars: readonly EodBar[], date: string): number {
  if (bars.length === 0) return -1;
  if (date <= bars[0]!.date) return 0;
  if (date >= bars[bars.length - 1]!.date) return bars.length - 1;
  const idx = findNearestIndexOnOrBefore(bars, date);
  return idx >= 0 ? idx : 0;
}

function findExactOrNearestIndex(bars: readonly EodBar[], date: string): number {
  if (bars.length === 0) return -1;
  if (date < bars[0]!.date || date > bars[bars.length - 1]!.date) return -1;
  return findNearestIndexOnOrBefore(bars, date);
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampCoord(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
