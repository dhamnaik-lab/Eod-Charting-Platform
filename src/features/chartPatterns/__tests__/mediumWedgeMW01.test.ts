import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import { latestWedgeSetup } from '@/features/chartPatterns/setups';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import tcsDailyBars from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// MW01: the wedge detector looked only at the 17 bars before the latest bar, so the TCS
// daily Rising Wedge of Oct-Dec 2026 (about 47 bars) was never seen. A medium pass
// (31-160 bars) is now tried when the short pass finds nothing. Mirrored in Rust
// (`native_scanner::parity::mw01_medium_wedge_matches_typescript_parity`).

const tcs = tcsDailyBars as EodBar[];
const breakdownBar: EodBar = { symbol: 'TCS', date: '2026-12-17', open: 2550, high: 2560, low: 2430, close: 2440, volume: 3_000_000 };
const mirror = (bars: EodBar[]): EodBar[] => bars.map((bar) => ({
  ...bar, open: 6000 - bar.open, high: 6000 - bar.low, low: 6000 - bar.high, close: 6000 - bar.close,
}));

function run(id: string, bars: EodBar[]): ScannerResult | null {
  const definition = chartPatternScannerDefinitions.find((entry) => entry.id === id)!;
  return runChartPatternScanner({ symbol: 'TCS', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'TCS' }, bars }, definition);
}

const lines = (result: ScannerResult | null) => result?.chartPattern?.geometry?.trendLines?.map((line) => [line.role, line.start.date, line.end.date]);

describe('MW01: medium wedge pass', () => {
  it('finds the developing TCS daily Rising Wedge of 8 Oct - 15 Dec 2026 (real NSE bars)', () => {
    expect(tcs).toHaveLength(300);
    expect(tcs[tcs.length - 1]!.date).toBe('2026-12-16');
    const setup = latestWedgeSetup(tcs, 'rising');
    expect(setup).not.toBeNull();
    expect(setup!.baseBars[0]!.date).toBe('2026-10-08');
    expect(setup!.baseBars).toHaveLength(47);
    expect(setup!.upperLevel).toBeCloseTo(2761.4375, 3);
    expect(setup!.lowerLevel).toBeCloseTo(2462.6333, 3);
    expect(setup!.rangeRatio).toBeCloseTo(0.575, 4);
    expect(setup!.lines!.upper.start).toEqual({ date: '2026-10-23', price: 2625 });
    expect(setup!.lines!.lower.start).toEqual({ date: '2026-10-08', price: 2060 });
    expect(latestWedgeSetup(tcs, 'falling')).toBeNull();

    // Close 2,562.1 is still inside the lines: not completed, but developing.
    expect(run('chart_rising_wedge_top', tcs)).toBeNull();
    const developing = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'TCS' }, bars: tcs, scannerIds: ['chart_rising_wedge_top'],
    });
    expect(developing).toHaveLength(1);
    expect(developing[0]!.chartPattern?.breakoutLevel).toBeCloseTo(2462.6333, 3);
    expect(developing[0]!.chartPattern?.patternStartDate).toBe('2026-10-08');
    expect(lines(developing[0]!)).toEqual([
      ['upper', '2026-10-23', '2026-12-16'],
      ['lower', '2026-10-08', '2026-12-16'],
    ]);
  });

  it('reports a completed Rising Wedge on a close below the lower line', () => {
    const result = run('chart_rising_wedge_top', [...tcs, breakdownBar]);
    expect(result?.matched).toBe(true);
    expect(result!.direction).toBe('bearish');
    expect(result!.chartPattern!.breakoutLevel).toBeCloseTo(2471.2, 3);
    expect(result!.chartPattern!.resistanceLevel).toBeCloseTo(2765.125, 3);
    expect(result!.chartPattern!.patternStartDate).toBe('2026-10-08');
    expect(lines(result)).toEqual([
      ['upper', '2026-10-23', '2026-12-17'],
      ['lower', '2026-10-08', '2026-12-17'],
    ]);
  });

  it('finds the mirrored Falling Wedge, developing and completed', () => {
    const mirrored = mirror(tcs);
    const setup = latestWedgeSetup(mirrored, 'falling');
    expect(setup!.baseBars[0]!.date).toBe('2026-10-08');
    expect(setup!.upperLevel).toBeCloseTo(3537.3667, 3);
    expect(setup!.lowerLevel).toBeCloseTo(3238.5625, 3);
    expect(setup!.lines!.upper.start).toEqual({ date: '2026-10-08', price: 3940 });
    expect(setup!.lines!.lower.start).toEqual({ date: '2026-10-23', price: 3375 });
    expect(run('chart_falling_wedge_bottom', mirrored)).toBeNull();

    const result = run('chart_falling_wedge_bottom', mirror([...tcs, breakdownBar]));
    expect(result?.matched).toBe(true);
    expect(result!.direction).toBe('bullish');
    expect(result!.chartPattern!.breakoutLevel).toBeCloseTo(3528.8, 3);
  });

  it('finds no wedge in a parallel rising channel', () => {
    const bars: EodBar[] = Array.from({ length: 120 }, (_, i) => {
      const close = 100 + i * 0.5 + (i % 10 < 5 ? 2 : -2);
      return {
        symbol: 'CHN', date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
        open: close, high: close + 1, low: close - 1, close, volume: 1000,
      };
    });
    expect(latestWedgeSetup(bars, 'rising')).toBeNull();
    expect(latestWedgeSetup(bars, 'falling')).toBeNull();
  });
});
