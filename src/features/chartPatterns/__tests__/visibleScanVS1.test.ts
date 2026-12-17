import { describe, expect, it } from 'vitest';
import {
  findVisibleScanCandidates,
  scanVisibleChartPatterns,
  selectVisibleScanPatterns,
  visibleScanSwingScales,
  VISIBLE_SCAN_DEFAULT_MAX_RESULTS,
} from '@/features/chartPatterns/visibleScan';
import { buildReversalShapeAnchors } from '@/features/chartPatterns/patternToDrawings';
import { averageTrueRange } from '@/features/autoDraw/engine';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import type { OHLCBar } from '@/engine/types';
import tcsDailyBars from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// VS1: whole-chart pattern scan sized to the visible range (swing shapes at up to three
// zigzag sizes, scored and staged by the existing rules, non-overlapping selection).

const tcs = tcsDailyBars as EodBar[];
const target = { exchange: 'NSE', symbol: 'TCS' };
const indexOf = (date: string) => tcs.findIndex((bar) => bar.date === date);
const pivotDates = (result: ScannerResult) => result.chartPattern?.pivots?.map((pivot) => pivot.date);

describe('VS1: visible-range pattern scan', () => {
  it('reads the TCS daily swings at up to three sizes', () => {
    const range = { startIndex: 50, endIndex: 299 };
    const atr = averageTrueRange(tcs, range);
    const scales = visibleScanSwingScales(tcs, range, atr);
    expect(scales.map((scale) => scale.multiplier)).toEqual([6, 3, 2]);
    expect(scales[0]!.swings.length).toBeLessThanOrEqual(8);
    expect(scales.every((scale) => scale.swings.every((swing, i, all) => i === 0 || swing.kind !== all[i - 1]!.kind))).toBe(true);
  });

  it('finds the TCS Double Bottom of 1 Jul and 29 Sep 2026, completed on 21 Oct (real NSE bars)', () => {
    const range = { startIndex: 50, endIndex: 299 };
    const candidates = findVisibleScanCandidates(tcs, range, averageTrueRange(tcs, range));
    const w = candidates.filter(
      (candidate) =>
        candidate.scannerId === 'chart_double_bottom' &&
        tcs[candidate.bodyStart]!.date === '2026-07-01' &&
        tcs[candidate.bodyEnd]!.date === '2026-09-29',
    );
    expect(w.length).toBeGreaterThan(0);
    expect(w[0]!.status).toEqual({ kind: 'completed', index: indexOf('2026-10-21') });
    expect(w[0]!.trigger).toBe(2495);
    // VS3: the drawn span runs from before L1 to the breakout bar.
    expect(w[0]!.spanStart).toBeLessThan(w[0]!.bodyStart);
    expect(w[0]!.spanEnd).toBe(indexOf('2026-10-21'));
    expect(candidates.every((c) => c.spanStart <= c.bodyStart && c.spanEnd >= c.bodyEnd)).toBe(true);

    const output = scanVisibleChartPatterns(target, tcs, range, { scannerIds: ['chart_double_bottom'] })!;
    const chosen = output.results.find((result) => pivotDates(result)?.join() === '2026-07-01,2026-09-29');
    expect(chosen).toBeTruthy();
    expect(chosen!.date).toBe('2026-10-21');
    expect(chosen!.direction).toBe('bullish');
    expect(chosen!.chartPattern?.breakoutLevel).toBe(2495);
    expect(chosen!.chartPattern?.geometry?.family).toBe('double-top-bottom');
    expect(typeof chosen!.chartPattern?.qualityScore).toBe('number');
    expect(chosen!.chartPattern?.lifecycle?.stage).toBeTruthy();

    // WM01 draws it as a filled W.
    const chartBars: OHLCBar[] = tcs.map((bar, index) => ({ ...bar, timestamp: index }));
    const shape = buildReversalShapeAnchors(chartBars, chosen!.chartPattern!.geometry!, chosen!.date);
    expect(shape?.kind).toBe('doubleTopBottomPattern');
    expect(shape!.anchors.map((anchor) => chartBars[anchor.barIndex]!.date).slice(1)).toEqual([
      '2026-07-01', '2026-07-30', '2026-09-29', '2026-10-21',
    ]);
  });

  it('reads nothing after the visible range: the same W is developing on 19 Oct', () => {
    const end = indexOf('2026-10-19');
    const output = scanVisibleChartPatterns(target, tcs, { startIndex: end - 249, endIndex: end }, {
      scannerIds: ['chart_double_bottom'],
    })!;
    const w = output.results.find((result) => pivotDates(result)?.join() === '2026-07-01,2026-09-29');
    expect(w).toBeTruthy();
    expect(w!.date).toBe('2026-10-19');
    expect(['developing', 'near-breakout']).toContain(w!.chartPattern?.lifecycle?.stage);
    expect(output.results.every((result) => result.date <= '2026-10-19')).toBe(true);
  });

  it('returns non-overlapping, scored patterns across the whole visible TCS chart', () => {
    const output = scanVisibleChartPatterns(target, tcs, { startIndex: 50, endIndex: 299 })!;
    expect(output.candidateCount).toBeGreaterThan(output.results.length);
    expect(output.results.length).toBeGreaterThan(1);
    expect(output.results.length).toBeLessThanOrEqual(VISIBLE_SCAN_DEFAULT_MAX_RESULTS);
    const spans = output.results.map((result) => {
      const dates = pivotDates(result)!;
      return [indexOf(dates[0]!), indexOf(dates[dates.length - 1]!)] as const;
    });
    for (let i = 1; i < spans.length; i += 1) {
      expect(spans[i]![0]).toBeGreaterThan(spans[i - 1]![1]);
    }
    // VS3: nothing starts before the previous pattern's breakout (drawn spans do not overlap).
    const ends = output.results.map((result) => indexOf(result.date));
    for (let i = 1; i < spans.length; i += 1) {
      expect(spans[i]![0]).toBeGreaterThan(ends[i - 1]!);
    }
    for (const result of output.results) {
      expect(result.source).toBe('EODChartPatternVisibleScan_v1');
      expect(result.date <= '2026-12-16').toBe(true);
      expect(typeof result.chartPattern?.qualityScore).toBe('number');
      expect(result.chartPattern?.geometry).toBeTruthy();
    }
  });

  it('selects best quality first, drops overlaps unless nested, and honours the limits', () => {
    const entry = (id: string, bodyStart: number, bodyEnd: number, quality: number) => ({
      result: { scannerId: id }, bodyStart, bodyEnd, quality,
    });
    const entries = [
      entry('big', 0, 100, 80),
      entry('inside', 20, 40, 75),
      entry('straddle', 90, 120, 90),
      entry('later', 130, 150, 60),
      entry('weak', 160, 170, 30),
    ];
    expect(selectVisibleScanPatterns(entries).map((e) => e.result.scannerId)).toEqual(['inside', 'straddle', 'later', 'weak']);
    expect(selectVisibleScanPatterns(entries, { minQuality: 50 }).map((e) => e.result.scannerId)).toEqual(['inside', 'straddle', 'later']);
    expect(selectVisibleScanPatterns(entries, { maxResults: 2 }).map((e) => e.result.scannerId)).toEqual(['inside', 'straddle']);
    expect(selectVisibleScanPatterns([entry('big', 0, 100, 80), entry('inside', 20, 40, 75)], { allowNested: true })
      .map((e) => e.result.scannerId)).toEqual(['big', 'inside']);
    expect(selectVisibleScanPatterns([entry('big', 0, 100, 80), entry('inside', 20, 40, 75)])
      .map((e) => e.result.scannerId)).toEqual(['big']);
  });

  it('returns null with too few bars or a flat range', () => {
    expect(scanVisibleChartPatterns(target, tcs.slice(0, 20), { startIndex: 0, endIndex: 19 })).toBeNull();
    const flat = Array.from({ length: 80 }, (_, i) => ({
      symbol: 'F', date: `2026-01-${String(i + 1).padStart(2, '0')}`, open: 10, high: 10, low: 10, close: 10, volume: 1,
    }));
    expect(scanVisibleChartPatterns(target, flat, { startIndex: 0, endIndex: 79 })).toBeNull();
  });
});
