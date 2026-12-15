import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import {
  latestFailedBreakSetup,
  latestFlatBaseSetup,
  latestTightConsolidationSetup,
} from '@/features/chartPatterns/setups';
import { NATIVE_SCAN_LIMITS, NATIVE_SUPPORTED_PATTERN_IDS } from '@/platform/nativeScanContract';
import { coreOhlcvScannerDefinitions } from '@/plugins/scanner/coreOhlcvScanners';
import type { EodBar, ScannerResult } from '@/features/scanner/types';
import {
  ACP07_BATCH1_BAR_BUILDERS,
  ACP07_BATCH1_PATTERN_IDS,
  generateAcp07Batch1Fixtures,
  makeFailedBreakdownBars,
  makeFailedBreakoutBars,
  makeFlatBaseBars,
  makeTightConsolidationBars,
  writeAcp07Batch1Fixtures,
  type Acp07Batch1PatternId,
} from '@/features/scanner/__tests__/acp07Batch1FixtureGenerator';

const FIXTURE_PATH = resolve(
  process.cwd(),
  'src/features/scanner/fixtures/nativeChartPatternsAcp07Batch1ParityFixtures.v1.json',
);

function scan(patternId: string, bars: EodBar[]): ScannerResult | null {
  const def = chartPatternScannerDefinitions.find((d) => d.id === patternId)!;
  const symbol = bars[0]!.symbol;
  return runChartPatternScanner(
    { symbol, exchange: 'NSE', instrument: { exchange: 'NSE', symbol }, bars },
    def,
  );
}

function developing(patternId: string, bars: EodBar[]): ScannerResult[] {
  return detectDevelopingChartPatterns({
    target: { exchange: 'NSE', symbol: bars[0]!.symbol },
    bars,
    scannerIds: [patternId],
  });
}

describe('ACP-07 Batch 1: Flat Base, Tight Consolidation, Failed Breakout, Failed Breakdown', () => {
  it('registers all 4 patterns and fills the native rule budget exactly', () => {
    for (const id of ACP07_BATCH1_PATTERN_IDS) {
      expect(chartPatternScannerDefinitions.some((d) => d.id === id)).toBe(true);
      expect((NATIVE_SUPPORTED_PATTERN_IDS as readonly string[]).includes(id)).toBe(true);
    }
    expect(NATIVE_SUPPORTED_PATTERN_IDS).toHaveLength(105);
    expect(NATIVE_SUPPORTED_PATTERN_IDS.filter((id) => id.startsWith('chart_'))).toHaveLength(61);
    expect(new Set(NATIVE_SUPPORTED_PATTERN_IDS).size).toBe(105);
    expect(NATIVE_SCAN_LIMITS.maxRules).toBe(120);
    expect(NATIVE_SUPPORTED_PATTERN_IDS.length + coreOhlcvScannerDefinitions.length).toBeLessThanOrEqual(
      NATIVE_SCAN_LIMITS.maxRules,
    );
  });

  it('detects a confirmed Flat Base with base zone, both levels and a measured target', () => {
    const res = scan('chart_flat_base', makeFlatBaseBars('confirmed'));
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    expect(res?.values).toMatchObject({ base_high: 100.6, base_low: 96.1, depth_pct: 4.47, base_bars: 45, prior_advance_pct: 25 });
    expect(res?.chartPattern?.breakoutLevel).toBe(100.6);
    const geometry = res?.chartPattern?.geometry;
    expect(geometry?.zones).toHaveLength(1);
    expect(geometry?.trendLines).toHaveLength(2);
    expect(geometry?.targetProjection).toMatchObject({ breakoutPrice: 100.6, targetPrice: 105.1, stopLossPrice: 96.1 });

    expect(scan('chart_flat_base', makeFlatBaseBars('negative'))).toBeNull();
    const dev = developing('chart_flat_base', makeFlatBaseBars('developing'));
    expect(dev).toHaveLength(1);
    expect(['developing', 'near-breakout']).toContain(dev[0]?.chartPattern?.lifecycle?.stage);
  });

  it('rejects a Flat Base without the prior advance or with a base deeper than 15%', () => {
    const noTrend = makeFlatBaseBars('confirmed').map((bar, i) =>
      i < 20 ? { ...bar, open: 97.4, high: 98.5, low: 97.1, close: 98 } : bar,
    );
    expect(latestFlatBaseSetup(noTrend, true)).toBeNull();

    const deep = makeFlatBaseBars('confirmed').map((bar, i) => (i === 40 ? { ...bar, low: 84 } : bar));
    expect(latestFlatBaseSetup(deep, true)).toBeNull();
  });

  it('detects a confirmed Tight Consolidation with shrinking true range', () => {
    const bars = makeTightConsolidationBars('confirmed');
    const res = scan('chart_tight_consolidation', bars);
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    const setup = latestTightConsolidationSetup(bars, true)!;
    // The tightest qualifying window wins: the 12-bar range, not a longer one reaching into the advance.
    expect(setup.barCount).toBe(12);
    expect(setup.rangeLow).toBe(110.5);
    expect(setup.widthPct).toBe(2.21);
    expect(setup.contractionRatio).toBeLessThanOrEqual(0.7);
    expect(setup.rangeHigh).toBe(113);
    expect(res?.chartPattern?.breakoutLevel).toBe(113);
    expect(res?.chartPattern?.geometry?.family).toBe('coil');
    expect(res?.chartPattern?.geometry?.zones).toHaveLength(1);

    expect(scan('chart_tight_consolidation', makeTightConsolidationBars('negative'))).toBeNull();
    const dev = developing('chart_tight_consolidation', makeTightConsolidationBars('developing'));
    expect(dev).toHaveLength(1);
    expect(dev[0]?.chartPattern?.lifecycle?.stage).toBe('near-breakout');
  });

  it('rejects a Tight Consolidation whose true range is not contracting', () => {
    const bars = makeTightConsolidationBars('confirmed').map((bar, i) =>
      i >= 32 && i < 44 ? { ...bar, high: bar.close + 2, low: bar.close - 2 } : bar,
    );
    expect(latestTightConsolidationSetup(bars, true)).toBeNull();
  });

  it('detects a confirmed Failed Breakout (bull trap) as bearish with BO/TRAP markers', () => {
    const res = scan('chart_failed_breakout', makeFailedBreakoutBars('confirmed'));
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bearish');
    expect(res?.values).toMatchObject({ resistance: 100, breakout_price: 101.6, trap_high: 102.6, bars_to_failure: 2 });
    const geometry = res?.chartPattern?.geometry;
    expect(geometry?.pivotMarkers?.map((m) => m.label)).toEqual(['BO', 'TRAP']);
    expect(geometry?.targetProjection).toMatchObject({ breakoutPrice: 100, targetPrice: 95.8, stopLossPrice: 102.6 });

    // A close only 0.6% back below resistance is not a decisive failure.
    expect(scan('chart_failed_breakout', makeFailedBreakoutBars('negative'))).toBeNull();
    const dev = developing('chart_failed_breakout', makeFailedBreakoutBars('developing'));
    expect(dev).toHaveLength(1);
    expect(dev[0]?.direction).toBe('bearish');
  });

  it('detects a confirmed Failed Breakdown (bear trap) as bullish with BD/TRAP markers', () => {
    const res = scan('chart_failed_breakdown', makeFailedBreakdownBars('confirmed'));
    expect(res?.matched).toBe(true);
    expect(res?.direction).toBe('bullish');
    expect(res?.values).toMatchObject({ support: 95, breakdown_price: 93.4, trap_low: 92.4, bars_to_failure: 2 });
    const geometry = res?.chartPattern?.geometry;
    expect(geometry?.pivotMarkers?.map((m) => m.label)).toEqual(['BD', 'TRAP']);
    expect(geometry?.targetProjection).toMatchObject({ breakoutPrice: 95, targetPrice: 99.2, stopLossPrice: 92.4 });

    expect(scan('chart_failed_breakdown', makeFailedBreakdownBars('negative'))).toBeNull();
    const dev = developing('chart_failed_breakdown', makeFailedBreakdownBars('developing'));
    expect(dev).toHaveLength(1);
    expect(dev[0]?.direction).toBe('bullish');
  });

  it('ignores an intraday poke that never closes beyond the level, and a break older than 5 bars', () => {
    const wickOnly = makeFailedBreakoutBars('confirmed').map((bar, i) =>
      i === 27 ? { ...bar, close: 99.8 } : bar,
    );
    expect(latestFailedBreakSetup(wickOnly, 'breakout', true)).toBeNull();

    const stale = makeFailedBreakoutBars('confirmed');
    const holding = stale[28]!;
    const late = [...stale.slice(0, 29), holding, holding, holding, holding, stale[29]!].map((bar, i) => ({
      ...bar,
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    }));
    expect(latestFailedBreakSetup(late, 'breakout', true)).toBeNull();
  });

  it('is strictly causal: fires only on the confirming bar and never depends on later bars', () => {
    for (const patternId of ACP07_BATCH1_PATTERN_IDS) {
      const bars = ACP07_BATCH1_BAR_BUILDERS[patternId as Acp07Batch1PatternId]('confirmed');
      const confirmed = scan(patternId, bars);
      expect(confirmed?.date, patternId).toBe(bars[bars.length - 1]!.date);
      // One bar earlier the confirmation has not happened yet.
      expect(scan(patternId, bars.slice(0, -1)), patternId).toBeNull();
      // Appending arbitrary future bars cannot change what was reported as of the confirming bar.
      const last = bars[bars.length - 1]!;
      const future: EodBar[] = [1, 2, 3].map((k) => ({
        ...last,
        date: new Date(Date.UTC(2027, 0, k)).toISOString().slice(0, 10),
        open: last.close * (1 + 0.2 * k),
        high: last.close * (1 + 0.3 * k),
        low: last.close * (1 - 0.3 * k),
        close: last.close * (1 - 0.2 * k),
      }));
      const extended = [...bars, ...future];
      const replayed = scan(patternId, extended.slice(0, bars.length));
      expect({ ...replayed, generatedAt: '' }, patternId).toEqual({ ...confirmed, generatedAt: '' });
    }
  });

  it('keeps the committed TypeScript -> Rust parity fixture in step with live evaluation', async () => {
    if (process.env.GENERATE_ACP07_BATCH1_FIXTURES === '1') {
      await writeAcp07Batch1Fixtures();
    }
    expect(existsSync(FIXTURE_PATH), `missing ${FIXTURE_PATH}`).toBe(true);
    const committed = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    const regenerated = JSON.parse(JSON.stringify(await generateAcp07Batch1Fixtures()));
    expect(committed).toEqual(regenerated);
    expect(committed.manifest).toHaveLength(4);
    expect(committed.scenarios).toHaveLength(12);
    for (const scenario of committed.scenarios) {
      const expectedMatches = scenario.category === 'positive' ? 1 : 0;
      expect(scenario.response.latestResults, scenario.id).toHaveLength(expectedMatches);
    }
  });
});
