import { describe, expect, it, vi } from 'vitest';
import fixture from '@/features/scanner/fixtures/nativeAdjustedParityFixtures.v1.json';
import { NATIVE_CANONICAL_ADJUSTED_BASIS_KEY } from '@/features/scanner/nativeScanContract';
import { CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS } from '@/plugins/scanner/scannerChartPriceBasis';
import { runCoreEodScannerBatch } from '@/plugins/scanner/scannerRunner';
import type { EodDataResult } from '@/platform';

interface ExpectedFixtureMatch {
  scannerId: string;
  date: string;
  direction: string;
  values: Record<string, number | string | boolean | null | undefined>;
}

function sortMatches<T extends { scannerId: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.scannerId.localeCompare(b.scannerId));
}

describe('Phase 3 cross-language canonical adjusted parity fixtures', () => {
  it('uses canonical Option A basis metadata', () => {
    expect(fixture.version).toBe(1);
    expect(fixture.basisKey).toBe(NATIVE_CANONICAL_ADJUSTED_BASIS_KEY);
    expect(fixture.scenarios).toHaveLength(3);
  });

  it.each(fixture.scenarios)(
    'matches expected canonical adjusted and raw results for $id',
    async (scenario) => {
      const adjustedGetEodData = vi.fn(async (): Promise<EodDataResult> => ({
        requestedSymbol: scenario.symbol,
        requestedExchange: scenario.exchange,
        adjusted: true,
        includeDividendAdjustments: false,
        includeRightsAdjustments: true,
        instrument: {
          symbol: scenario.symbol,
          exchange: scenario.exchange,
          name: scenario.symbol,
          isActive: true,
        },
        bars: scenario.expectedAdjustedBars,
        events: [],
      }));

      const adjustedOutput = await runCoreEodScannerBatch(
        { getEodData: adjustedGetEodData },
        {
          targets: [{ exchange: scenario.exchange, symbol: scenario.symbol }],
          scannerIds: scenario.scannerIds,
          lookbackBars: scenario.lookbackBars,
          priceBasis: 'adjusted',
          includeDividendAdjustments: false,
          includeRightsAdjustments: true,
        },
      );

      expect(adjustedGetEodData).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: scenario.symbol,
          exchange: scenario.exchange,
          adjusted: true,
          includeDividendAdjustments: false,
          includeRightsAdjustments: true,
        }),
      );
      expect(adjustedOutput.errors).toEqual([]);
      const actualAdj = sortMatches(adjustedOutput.results);
      const expectedAdj = sortMatches(
        scenario.expectedAdjustedMatches as readonly ExpectedFixtureMatch[],
      );
      expect(actualAdj.map((r) => r.scannerId)).toEqual(expectedAdj.map((e) => e.scannerId));
      actualAdj.forEach((result, index) => {
        const exp = expectedAdj[index]!;
        expect(result.date).toBe(exp.date);
        expect(result.direction).toBe(exp.direction);
        expect(result.priceBasis).toEqual(CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS);
        for (const [key, value] of Object.entries(exp.values)) {
          expect(result.values?.[key]).toEqual(value);
        }
      });

      const rawGetEodData = vi.fn(async (): Promise<EodDataResult> => ({
        requestedSymbol: scenario.symbol,
        requestedExchange: scenario.exchange,
        adjusted: false,
        includeDividendAdjustments: false,
        includeRightsAdjustments: false,
        instrument: {
          symbol: scenario.symbol,
          exchange: scenario.exchange,
          name: scenario.symbol,
          isActive: true,
        },
        bars: scenario.rawBars,
        events: [],
      }));

      const rawOutput = await runCoreEodScannerBatch(
        { getEodData: rawGetEodData },
        {
          targets: [{ exchange: scenario.exchange, symbol: scenario.symbol }],
          scannerIds: scenario.scannerIds,
          lookbackBars: scenario.lookbackBars,
          priceBasis: 'raw',
        },
      );
      expect(rawGetEodData).toHaveBeenCalledWith({
        symbol: scenario.symbol,
        exchange: scenario.exchange,
        to: undefined,
        databasePath: undefined,
      });
      expect(rawOutput.errors).toEqual([]);
      const actualRaw = sortMatches(rawOutput.results);
      const expectedRaw = sortMatches(
        scenario.expectedRawMatches as readonly ExpectedFixtureMatch[],
      );
      expect(actualRaw.map((r) => r.scannerId)).toEqual(expectedRaw.map((e) => e.scannerId));
      actualRaw.forEach((result, index) => {
        const exp = expectedRaw[index]!;
        expect(result.date).toBe(exp.date);
        expect(result.direction).toBe(exp.direction);
        expect(result.priceBasis).toBeUndefined();
        for (const [key, value] of Object.entries(exp.values)) {
          expect(result.values?.[key]).toEqual(value);
        }
      });
    },
  );
});
