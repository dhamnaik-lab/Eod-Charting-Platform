import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

// MED01: medium comparable-pivot pass. Double/Triple Tops and Bottoms whose pivots are
// 20 to 140 bars apart were missed: the short pass only compares the last two minor dips
// and needs the breakout within 8 bars, and the major pass needs 260+ bars of history and
// pivots at least 120 bars apart. The bar builders are mirrored in Rust
// (`native_scanner::parity::med01_medium_reversal_pass_matches_typescript_parity`).

function makeDate(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

interface FinalBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * Closes run in straight lines between `[index, close]` waypoints; the last waypoint is the
 * bar before the final (breakout) bar. Every other bar is open = close - 0.25, high/low = close +/- 0.6.
 */
export function makeWaypointBars(waypoints: Array<[number, number]>, finalBar: FinalBar): EodBar[] {
  const lastIndex = waypoints[waypoints.length - 1]![0];
  const bars: EodBar[] = [];
  let segment = 0;
  for (let i = 0; i <= lastIndex; i += 1) {
    while (segment < waypoints.length - 2 && i > waypoints[segment + 1]![0]) segment += 1;
    const [startIndex, startClose] = waypoints[segment]!;
    const [endIndex, endClose] = waypoints[segment + 1]!;
    const close = startClose + ((endClose - startClose) * (i - startIndex)) / (endIndex - startIndex);
    bars.push({
      symbol: 'MED',
      date: makeDate(i),
      open: Number((close - 0.25).toFixed(4)),
      high: Number((close + 0.6).toFixed(4)),
      low: Number((close - 0.6).toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: 100_000,
    });
  }
  bars.push({ symbol: 'MED', date: makeDate(lastIndex + 1), ...finalBar, volume: 250_000 });
  return bars;
}

const BREAKOUT_UP: FinalBar = { open: 103.8, high: 107, low: 103.5, close: 106 };
const BREAKOUT_DOWN: FinalBar = { open: 96.2, high: 96.5, low: 93, close: 94 };

/** 115 bars: lows at bars 30 and 95 (65 apart), peak at bar 60, breakout on bar 114. */
export function makeMediumDoubleBottomBars(reboundEndIndex = 113): EodBar[] {
  return makeWaypointBars([[0, 120], [30, 90], [60, 104], [95, 90.5], [reboundEndIndex, 103]], BREAKOUT_UP);
}

/** The Double Bottom mirrored around 100: highs at bars 30 and 95, breakdown on bar 114. */
export function makeMediumDoubleTopBars(): EodBar[] {
  return makeWaypointBars([[0, 80], [30, 110], [60, 96], [95, 109.5], [113, 97]], BREAKOUT_DOWN);
}

/** 150 bars: lows at bars 30, 80 and 130 (100 apart), breakout on bar 149. */
export function makeMediumTripleBottomBars(): EodBar[] {
  return makeWaypointBars(
    [[0, 120], [30, 90], [55, 104], [80, 90.5], [105, 104], [130, 90.2], [148, 103]],
    BREAKOUT_UP,
  );
}

function run(id: string, bars: EodBar[]): ScannerResult | null {
  const definition = chartPatternScannerDefinitions.find((entry) => entry.id === id)!;
  return runChartPatternScanner(
    { symbol: 'MED', exchange: 'NSE', instrument: { exchange: 'NSE', symbol: 'MED' }, bars },
    definition,
  );
}

describe('MED01: medium Double/Triple Top and Bottom pass', () => {
  it('detects a Double Bottom whose lows are 65 bars apart, with the breakout 19 bars later', () => {
    const bars = makeMediumDoubleBottomBars();
    expect(bars).toHaveLength(115);
    const result = run('chart_double_bottom', bars);

    expect(result?.matched).toBe(true);
    expect(result?.direction).toBe('bullish');
    const pivots = result!.chartPattern!.pivots!;
    expect(pivots.map((pivot) => pivot.index)).toEqual([30, 95]);
    expect(result!.chartPattern!.necklineLevel).toBeCloseTo(104.6, 4);
  });

  it('does not match one bar earlier, before the close is above the neckline', () => {
    expect(run('chart_double_bottom', makeMediumDoubleBottomBars().slice(0, -1))).toBeNull();
  });

  it('rejects a breakout that comes too long after the second low (41 bars, limit 25)', () => {
    expect(run('chart_double_bottom', makeMediumDoubleBottomBars(135))).toBeNull();
  });

  it('detects the mirrored Double Top', () => {
    const result = run('chart_double_top', makeMediumDoubleTopBars());
    expect(result?.matched).toBe(true);
    expect(result?.direction).toBe('bearish');
    expect(result!.chartPattern!.pivots!.map((pivot) => pivot.index)).toEqual([30, 95]);
  });

  it('detects a Triple Bottom whose lows span 100 bars', () => {
    const bars = makeMediumTripleBottomBars();
    expect(bars).toHaveLength(150);
    const result = run('chart_triple_bottom', bars);
    expect(result?.matched).toBe(true);
    expect(result!.chartPattern!.pivots!.map((pivot) => pivot.index)).toEqual([30, 80, 130]);
  });
});
