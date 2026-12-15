import { describe, expect, it } from 'vitest';
import {
  hasSlopedEnclosure,
  lineValueAt,
  resolveMeasuredMoveTarget,
  resolvePatternHeight,
  resolvePatternTriggers,
  shouldDrawPatternZone,
  type PatternLevelInput,
} from '@/features/chartPatterns/overlayLevels';
import type { ChartPatternGeometry } from '@/features/chartPatterns/types';
import { buildMiniChartCardScene } from '@/features/scanner/miniChartCardGeometry';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

const bars: EodBar[] = Array.from({ length: 25 }, (_, index) => ({
  symbol: 'OV1',
  date: `2028-06-${String(index + 1).padStart(2, '0')}`,
  open: 100,
  high: 120,
  low: 90,
  close: 105,
  volume: 100_000,
}));
const point = (index: number, price: number) => ({ date: bars[index]!.date, price });
const indexOf = (date: string) => bars.findIndex((bar) => bar.date === date);

const coilGeometry: ChartPatternGeometry = {
  family: 'coil',
  trendLines: [
    { id: 'upper', role: 'upper', start: point(2, 118), end: point(14, 112), extendRight: true },
    { id: 'lower', role: 'lower', start: point(2, 92), end: point(14, 98), extendRight: true },
  ],
  zones: [{ id: 'coil-base', role: 'base', startDate: bars[2]!.date, endDate: bars[14]!.date, low: 92, high: 118 }],
};

const rangeGeometry: ChartPatternGeometry = {
  family: 'range',
  trendLines: [
    { id: 'upper', role: 'resistance', start: point(4, 112), end: point(16, 112) },
    { id: 'lower', role: 'support', start: point(4, 98), end: point(16, 98) },
  ],
  zones: [{ id: 'range-base', role: 'base', startDate: bars[4]!.date, endDate: bars[16]!.date, low: 98, high: 112 }],
};

function input(overrides: Partial<PatternLevelInput>): PatternLevelInput {
  return { direction: 'bullish', geometry: coilGeometry, indexOf, atIndex: 20, ...overrides };
}

function developingResult(
  geometry: ChartPatternGeometry,
  direction: ScannerResult['direction'],
  extra: Partial<NonNullable<ScannerResult['chartPattern']>> = {},
): ScannerResult {
  return {
    symbol: 'OV1',
    exchange: 'NSE',
    scannerId: 'chart_fixture',
    scannerName: 'Fixture',
    categoryId: 'chart_patterns_structure',
    categoryName: 'Chart Patterns - Structures',
    date: bars[20]!.date,
    matched: true,
    direction,
    score: 76,
    generatedAt: '2028-06-21T00:00:00.000Z',
    chartPattern: {
      family: 'continuation',
      confidence: 70,
      patternStartDate: bars[2]!.date,
      patternEndDate: bars[20]!.date,
      lifecycle: { stage: 'developing', asOfDate: bars[20]!.date },
      geometry,
      ...extra,
    },
  };
}

describe('OV-1 overlayLevels: display-only trigger and measured target', () => {
  it('extrapolates boundary lines along their slope', () => {
    expect(lineValueAt(coilGeometry.trendLines![0]!, 20, indexOf)).toBe(109);
    expect(lineValueAt(coilGeometry.trendLines![1]!, 20, indexOf)).toBe(101);
    expect(lineValueAt(coilGeometry.trendLines![0]!, 2, indexOf)).toBe(118);
  });

  it('drops only base boxes that disagree with sloped boundaries', () => {
    expect(hasSlopedEnclosure(coilGeometry)).toBe(true);
    expect(shouldDrawPatternZone(coilGeometry.zones![0]!, coilGeometry)).toBe(false);
    expect(hasSlopedEnclosure(rangeGeometry)).toBe(false);
    expect(shouldDrawPatternZone(rangeGeometry.zones![0]!, rangeGeometry)).toBe(true);
    const gapZone = { id: 'gap', role: 'gap' as const, startDate: bars[3]!.date, endDate: bars[4]!.date, low: 100, high: 104 };
    expect(shouldDrawPatternZone(gapZone, coilGeometry)).toBe(true);
  });

  it('prefers an explicit breakout level, then the boundary in the signal direction, and both edges when two-sided', () => {
    expect(resolvePatternTriggers(input({ breakoutLevel: 115 }))).toEqual([{ side: 'up', price: 115 }]);
    expect(resolvePatternTriggers(input({ direction: 'bearish', necklineLevel: 96 }))).toEqual([{ side: 'down', price: 96 }]);
    expect(resolvePatternTriggers(input({ direction: 'bullish' }))).toEqual([{ side: 'up', price: 109 }]);
    expect(resolvePatternTriggers(input({ direction: 'bearish' }))).toEqual([{ side: 'down', price: 101 }]);
    expect(resolvePatternTriggers(input({ direction: 'neutral' }))).toEqual([
      { side: 'up', price: 109 },
      { side: 'down', price: 101 },
    ]);
  });

  it('measures the move from the pattern height at its start, and gives two-sided setups no target', () => {
    expect(resolvePatternHeight(input({}))).toBe(26);
    expect(resolveMeasuredMoveTarget(input({ direction: 'bullish' }))).toBe(135);
    expect(resolveMeasuredMoveTarget(input({ direction: 'bearish' }))).toBe(75);
    expect(resolveMeasuredMoveTarget(input({ direction: 'neutral' }))).toBeNull();
    // Without lines it falls back to the zone, then to resistance minus support.
    expect(resolvePatternHeight(input({ geometry: { family: 'range', zones: rangeGeometry.zones } }))).toBe(14);
    expect(resolvePatternHeight(input({ geometry: undefined, resistanceLevel: 110, supportLevel: 100 }))).toBe(10);
    expect(resolveMeasuredMoveTarget(input({ geometry: undefined }))).toBeNull();
  });
});

describe('OV-1 chart cards: same trigger and target rules as the main chart', () => {
  it('shows both BO edges and no base box for a two-sided developing coil', () => {
    const scene = buildMiniChartCardScene(bars, developingResult(coilGeometry, 'neutral'))!;
    expect(scene.zones).toHaveLength(0);
    expect(scene.levels.filter((level) => level.label.startsWith('BO')).map((level) => [level.label, level.price]))
      .toEqual([['BO↑', 109], ['BO↓', 101]]);
    expect(scene.levels.some((level) => level.label === 'T')).toBe(false);
  });

  it('shows one BO trigger and a measured target for a directional developing setup without its own target', () => {
    const triangle: ChartPatternGeometry = {
      family: 'triangle',
      trendLines: [
        { id: 'upper', role: 'resistance', start: point(2, 118), end: point(18, 118) },
        { id: 'lower', role: 'lower', start: point(2, 110), end: point(18, 116) },
      ],
    };
    const scene = buildMiniChartCardScene(bars, developingResult(triangle, 'bullish', { breakoutLevel: 118 }))!;
    expect(scene.levels.find((level) => level.id === 'breakout')?.price).toBe(118);
    expect(scene.levels.find((level) => level.id === 'target')?.price).toBe(126);

    const withOwnTarget = buildMiniChartCardScene(
      bars,
      developingResult(triangle, 'bullish', { breakoutLevel: 118, targetPrice: 124 }),
    )!;
    expect(withOwnTarget.levels.find((level) => level.id === 'target')?.price).toBe(124);
  });

  it('keeps the box for a range', () => {
    const scene = buildMiniChartCardScene(bars, developingResult(rangeGeometry, 'bullish'))!;
    expect(scene.zones).toHaveLength(1);
  });
});
