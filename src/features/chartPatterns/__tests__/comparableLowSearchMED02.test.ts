import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import tcsDailyBars from '@/features/chartPatterns/fixtures/tcsDailyMED02.v1.json';

// MED02: the medium pass used only the last two (three) swing pivots, so a dip inside a
// wide W (or a rally inside a wide M) hid the real bottoms (tops). When that check fails,
// the medium pass now keeps the latest swing pivot and searches back for comparable earlier
// ones with no bar between beyond the outermost of them. Mirrored in Rust
// (`native_scanner::parity::med02_comparable_low_search_matches_typescript_parity`).

function makeDate(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

/** Same builder as MED01: straight-line closes between `[index, close]` waypoints, then a final bar. */
function makeWaypointBars(
  waypoints: Array<[number, number]>,
  finalBar: { open: number; high: number; low: number; close: number },
): EodBar[] {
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

const BREAKOUT_UP = { open: 103.8, high: 107, low: 103.5, close: 106 };
const BREAKOUT_DOWN = { open: 96.2, high: 96.5, low: 93, close: 94 };

/** Lows at bars 30 and 95 with a dip to `dipClose` at bar 65 between them; breakout on bar 114. */
export function makeDippedDoubleBottomBars(dipClose = 97): EodBar[] {
  return makeWaypointBars(
    [[0, 120], [30, 90], [50, 104], [65, dipClose], [80, 103], [95, 90.5], [113, 103]],
    BREAKOUT_UP,
  );
}

/** The dipped Double Bottom mirrored around 100: highs at bars 30 and 95, breakdown on bar 114. */
export function makeRalliedDoubleTopBars(): EodBar[] {
  return makeWaypointBars(
    [[0, 80], [30, 110], [50, 96], [65, 103], [80, 97], [95, 109.5], [113, 97]],
    BREAKOUT_DOWN,
  );
}

function run(id: string, bars: EodBar[]): ScannerResult | null {
  const definition = chartPatternScannerDefinitions.find((entry) => entry.id === id)!;
  const symbol = bars[0]?.symbol ?? 'MED';
  return runChartPatternScanner(
    { symbol, exchange: 'NSE', instrument: { exchange: 'NSE', symbol }, bars },
    definition,
  );
}

const pivotDates = (result: ScannerResult | null) => result?.chartPattern?.pivots?.map((pivot) => pivot.date);

describe('MED02: comparable-low search in the medium Double/Triple pass', () => {
  it('finds a Double Bottom whose bottoms have a higher dip between them', () => {
    const bars = makeDippedDoubleBottomBars();
    const result = run('chart_double_bottom', bars);
    expect(result?.matched).toBe(true);
    expect(result!.chartPattern!.pivots!.map((pivot) => pivot.index)).toEqual([30, 95]);
    expect(result!.chartPattern!.necklineLevel).toBeCloseTo(104.6, 4);
  });

  it('does not pair the bottoms when a bar between them goes lower', () => {
    expect(run('chart_double_bottom', makeDippedDoubleBottomBars(80))).toBeNull();
  });

  it('finds the mirrored Double Top with a higher rally between the tops', () => {
    const result = run('chart_double_top', makeRalliedDoubleTopBars());
    expect(result?.matched).toBe(true);
    expect(result!.chartPattern!.pivots!.map((pivot) => pivot.index)).toEqual([30, 95]);
  });

  it('finds the TCS daily Double Bottom of 1 Jul and 29 Sep 2026 (real NSE bars)', () => {
    const bars = tcsDailyBars as EodBar[];
    expect(bars).toHaveLength(300);
    expect(bars[bars.length - 1]!.date).toBe('2026-10-22');

    const result = run('chart_double_bottom', bars);
    expect(result?.matched).toBe(true);
    expect(pivotDates(result)).toEqual(['2026-07-01', '2026-09-29']);
    expect(result!.chartPattern!.necklineLevel).toBe(2495);

    // One bar earlier the short pass still reports its small W of 29 Sep and 8 Oct.
    expect(pivotDates(run('chart_double_bottom', bars.slice(0, -1)))).toEqual(['2026-09-29', '2026-10-08']);
  });
});
