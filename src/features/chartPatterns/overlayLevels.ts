import type {
  ChartPatternGeometry,
  ChartPatternGeometryTrendLine,
  ChartPatternGeometryZone,
} from '@/features/chartPatterns/types';
import type { ScannerDirection } from '@/features/scanner/types';

/**
 * OV-1 — Display-only trade levels for developing chart-pattern overlays.
 *
 * Resolves the breakout trigger(s) and a measured-move target for a forming or
 * near-breakout setup so the chart cards can draw them. Nothing here is stored on the
 * scan result: lifecycle stages, alerts, statistics and the scan cache never see these
 * values. Only the pattern's own geometry and levels are used, and line values are taken
 * at `atIndex` (the setup's own bar), so the levels stay causal.
 *
 * `ChartCanvas.buildScannerOverlayDrawings` applies the same rules inline because its unit
 * tests load that function on its own; `ScannerOverlayGeometry.test.ts` checks that the
 * two agree.
 */

export interface PatternLevelInput {
  direction: ScannerDirection | undefined;
  breakoutLevel?: number;
  necklineLevel?: number;
  resistanceLevel?: number;
  supportLevel?: number;
  geometry?: ChartPatternGeometry;
  /** Bar index of a date in the caller's bar series, or -1 when it is not there. */
  indexOf: (date: string) => number;
  /** Bar index at which boundary lines are evaluated: the setup's own bar. */
  atIndex: number;
}

export interface PatternTrigger {
  side: 'up' | 'down';
  price: number;
}

const UPPER_ROLES: ReadonlySet<ChartPatternGeometryTrendLine['role']> = new Set(['upper', 'resistance']);
const LOWER_ROLES: ReadonlySet<ChartPatternGeometryTrendLine['role']> = new Set(['lower', 'support']);

/** Relative change across a line below which it is treated as flat. */
const FLAT_LINE_TOLERANCE = 0.002;

function isPositivePrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Value of a boundary line at `index`, extrapolated along its slope beyond its end points. */
export function lineValueAt(
  line: ChartPatternGeometryTrendLine,
  index: number,
  indexOf: (date: string) => number,
): number | null {
  if (!isPositivePrice(line.start.price) || !isPositivePrice(line.end.price)) return null;
  const startIndex = indexOf(line.start.date);
  const endIndex = indexOf(line.end.date);
  if (startIndex < 0 || endIndex < 0) return null;
  if (endIndex === startIndex) return line.end.price;
  const slope = (line.end.price - line.start.price) / (endIndex - startIndex);
  const value = line.start.price + slope * (index - startIndex);
  return isPositivePrice(value) ? value : null;
}

function findLine(
  geometry: ChartPatternGeometry | undefined,
  roles: ReadonlySet<ChartPatternGeometryTrendLine['role']>,
): ChartPatternGeometryTrendLine | undefined {
  return geometry?.trendLines?.find((line) => roles.has(line.role));
}

function firstZone(geometry: ChartPatternGeometry | undefined): ChartPatternGeometryZone | undefined {
  return geometry?.zones?.find((zone) => Number.isFinite(zone.low) && Number.isFinite(zone.high));
}

function isSloped(line: ChartPatternGeometryTrendLine): boolean {
  const reference = Math.max(Math.abs(line.start.price), Math.abs(line.end.price), 1e-9);
  return Math.abs(line.end.price - line.start.price) / reference > FLAT_LINE_TOLERANCE;
}

/**
 * True when the pattern has an upper and a lower boundary line and at least one of them
 * slopes. A flat `base` box then disagrees with the shape and is not drawn.
 */
export function hasSlopedEnclosure(geometry: ChartPatternGeometry | undefined): boolean {
  const upper = findLine(geometry, UPPER_ROLES);
  const lower = findLine(geometry, LOWER_ROLES);
  if (!upper || !lower) return false;
  return isSloped(upper) || isSloped(lower);
}

/** Whether a zone is drawn: `base` boxes are dropped for sloped enclosures. */
export function shouldDrawPatternZone(
  zone: ChartPatternGeometryZone,
  geometry: ChartPatternGeometry | undefined,
): boolean {
  return !(zone.role === 'base' && hasSlopedEnclosure(geometry));
}

function upperBoundaryAt(input: PatternLevelInput): number | null {
  const line = findLine(input.geometry, UPPER_ROLES);
  const fromLine = line ? lineValueAt(line, input.atIndex, input.indexOf) : null;
  if (fromLine !== null) return fromLine;
  const zone = firstZone(input.geometry);
  if (zone) return Math.max(zone.low, zone.high);
  return isPositivePrice(input.resistanceLevel) ? input.resistanceLevel : null;
}

function lowerBoundaryAt(input: PatternLevelInput): number | null {
  const line = findLine(input.geometry, LOWER_ROLES);
  const fromLine = line ? lineValueAt(line, input.atIndex, input.indexOf) : null;
  if (fromLine !== null) return fromLine;
  const zone = firstZone(input.geometry);
  if (zone) return Math.min(zone.low, zone.high);
  return isPositivePrice(input.supportLevel) ? input.supportLevel : null;
}

/**
 * Breakout trigger(s). An explicit breakout level or neckline wins; otherwise the boundary
 * in the signal's direction at `atIndex`; a neutral (two-sided) setup gets both edges.
 */
export function resolvePatternTriggers(input: PatternLevelInput): PatternTrigger[] {
  const explicit = isPositivePrice(input.breakoutLevel)
    ? input.breakoutLevel
    : isPositivePrice(input.necklineLevel)
      ? input.necklineLevel
      : null;
  if (explicit !== null) {
    return [{ side: input.direction === 'bearish' ? 'down' : 'up', price: explicit }];
  }

  const triggers: PatternTrigger[] = [];
  if (input.direction !== 'bearish') {
    const upper = upperBoundaryAt(input);
    if (upper !== null) triggers.push({ side: 'up', price: upper });
  }
  if (input.direction !== 'bullish') {
    const lower = lowerBoundaryAt(input);
    if (lower !== null) triggers.push({ side: 'down', price: lower });
  }
  return triggers;
}

/**
 * Pattern height for a measured move: the spread between the boundary lines where the
 * pattern starts, else the first zone's height, else resistance minus support.
 */
export function resolvePatternHeight(input: PatternLevelInput): number | null {
  const upper = findLine(input.geometry, UPPER_ROLES);
  const lower = findLine(input.geometry, LOWER_ROLES);
  if (upper && lower) {
    const startIndexes = [input.indexOf(upper.start.date), input.indexOf(lower.start.date)].filter((i) => i >= 0);
    if (startIndexes.length > 0) {
      const startIndex = Math.min(...startIndexes);
      const top = lineValueAt(upper, startIndex, input.indexOf);
      const bottom = lineValueAt(lower, startIndex, input.indexOf);
      if (top !== null && bottom !== null && top > bottom) return top - bottom;
    }
  }
  const zone = firstZone(input.geometry);
  if (zone && Math.abs(zone.high - zone.low) > 0) return Math.abs(zone.high - zone.low);
  if (
    isPositivePrice(input.resistanceLevel) &&
    isPositivePrice(input.supportLevel) &&
    input.resistanceLevel > input.supportLevel
  ) {
    return input.resistanceLevel - input.supportLevel;
  }
  return null;
}

/**
 * Measured-move target: one trigger plus (or minus) the pattern height. Two-sided setups
 * get none, because the direction is not known yet.
 */
export function resolveMeasuredMoveTarget(input: PatternLevelInput): number | null {
  if (input.direction !== 'bullish' && input.direction !== 'bearish') return null;
  const triggers = resolvePatternTriggers(input);
  if (triggers.length !== 1) return null;
  const height = resolvePatternHeight(input);
  if (height === null) return null;
  const trigger = triggers[0]!;
  const target = trigger.side === 'up' ? trigger.price + height : trigger.price - height;
  return isPositivePrice(target) ? target : null;
}
