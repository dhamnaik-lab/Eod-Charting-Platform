import { describe, expect, it } from 'vitest';
import type { OHLCBar } from '@/engine/types';
import {
  buildScannerPatternDrawingOverlay,
  buildScannerPatternMapEntries,
  clusterScannerPatternMapEntries,
  DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
} from '@/plugins/scanner/scannerPatternMap';
import {
  CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
  resolveScannerOverlayPriceBasis,
} from '@/features/scanner/scannerChartPriceBasis';
import type { ScannerDefinition, ScannerResult } from '@/plugins/scanner/types';

const definitions = new Map<string, ScannerDefinition>([
  ['range', definition('range', 1)],
  ['reversal', definition('reversal', 3)],
]);

describe('scanner historical Pattern Map', () => {
  it('includes only grouped historical chart-pattern episodes', () => {
    const entries = buildScannerPatternMapEntries(
      [historicalResult('range', '2026-01-10'), latestOnlyResult()],
      definitions,
      DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      date: '2026-01-10',
      family: 'neutral-bilateral',
      priority: 1,
      status: 'confirmed',
      editable: true,
    });
  });

  it('applies family, direction, priority, and status filters without inventing developing candidates', () => {
    const results = [historicalResult('range', '2026-01-10'), historicalResult('reversal', '2026-01-11', 'bearish')];

    expect(
      buildScannerPatternMapEntries(results, definitions, {
        family: 'neutral-bilateral',
        direction: 'all',
        priority: 'high',
        status: 'confirmed',
      }),
    ).toHaveLength(1);
    expect(
      buildScannerPatternMapEntries(results, definitions, {
        family: 'all',
        direction: 'all',
        priority: 'all',
        status: 'developing',
      }),
    ).toHaveLength(0);
  });

  it('clusters same-date map entries while retaining a representative stored episode', () => {
    const entries = buildScannerPatternMapEntries(
      [historicalResult('range', '2026-01-10'), historicalResult('reversal', '2026-01-10', 'bearish')],
      definitions,
      DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
    );
    const clusters = clusterScannerPatternMapEntries(entries);

    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({ date: '2026-01-10', count: 2, representativeId: entries[0]?.id });
  });

  it('builds a full ScannerChartOverlay from a map entry carrying geometry and levels', () => {
    const entries = buildScannerPatternMapEntries(
      [historicalResult('range', '2026-01-10')],
      definitions,
      DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
    );
    expect(entries).toHaveLength(1);
    const overlay = buildScannerPatternDrawingOverlay(entries[0]);
    expect(overlay).not.toBeNull();
    expect(overlay).toMatchObject({
      date: '2026-01-10',
      scannerName: 'range',
      contextBars: 260,
      geometry: { family: 'range' },
    });
  });

  it('propagates patternStartDate and scan context so Adjusted and non-Daily overlays fast-path without dropping', () => {
    const sourceBars: OHLCBar[] = [
      { date: '2026-01-05', timestamp: Date.UTC(2026, 0, 5), open: 100, high: 112, low: 98, close: 108, volume: 1000 },
      { date: '2026-01-10', timestamp: Date.UTC(2026, 0, 10), open: 108, high: 115, low: 104, close: 111, volume: 1200 },
    ];
    const result = historicalResult('chart_head_shoulders', '2026-01-10', 'bearish');
    result.chartPattern!.patternStartDate = '2026-01-05';

    const entries = buildScannerPatternMapEntries(
      [result],
      new Map([['chart_head_shoulders', definition('chart_head_shoulders', 1)]]),
      DEFAULT_SCANNER_PATTERN_MAP_FILTERS,
      {
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        contextBars: 220,
        sourceBars,
        timeframe: 'W',
      },
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      patternStartDate: '2026-01-05',
      priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
      databasePath: 'DB_A',
      contextBars: 220,
      sourceBars,
      timeframe: 'W',
    });

    const overlay = buildScannerPatternDrawingOverlay(entries[0]);
    expect(overlay).not.toBeNull();

    // Matching Adjusted + Weekly context returns the overlay directly without re-running daily evaluation
    const resolvedSame = resolveScannerOverlayPriceBasis(overlay, {
      instrument: { exchange: 'NSE_INDEX', symbol: 'NIFTY' },
      bars: sourceBars,
      priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
      databasePath: 'DB_A',
      timeframe: 'W',
    });
    expect(resolvedSame).toBe(overlay);

    // Switching chart timeframe or database rejects stale map overlays
    expect(
      resolveScannerOverlayPriceBasis(overlay, {
        instrument: { exchange: 'NSE_INDEX', symbol: 'NIFTY' },
        bars: sourceBars,
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        databasePath: 'DB_A',
        timeframe: 'D',
      }),
    ).toBeNull();
    expect(
      resolveScannerOverlayPriceBasis(overlay, {
        instrument: { exchange: 'NSE_INDEX', symbol: 'NIFTY' },
        bars: sourceBars,
        priceBasis: CANONICAL_ADJUSTED_SCANNER_PRICE_BASIS,
        databasePath: 'DB_B',
        timeframe: 'W',
      }),
    ).toBeNull();
  });
});

function definition(id: string, priority: 1 | 2 | 3): ScannerDefinition {
  return {
    id,
    name: id,
    categoryId: 'chart',
    categoryName: 'Chart Patterns',
    priority,
    scannerType: 'pattern',
    description: '',
    logicText: '',
    requiredData: ['ohlcv'],
    suggestedOutputColumns: [],
    implementationStatus: 'ready_for_engine',
  };
}

function historicalResult(scannerId: string, date: string, direction: 'bullish' | 'bearish' | 'neutral' = 'neutral'): ScannerResult {
  const family = scannerId === 'range' ? 'neutral-bilateral' : 'reversal';
  return {
    symbol: 'NIFTY',
    exchange: 'NSE_INDEX',
    scannerId,
    scannerName: scannerId,
    categoryId: 'chart',
    categoryName: 'Chart Patterns',
    date,
    matched: true,
    direction,
    generatedAt: '2026-01-10T00:00:00.000Z',
    history: { firstMatchedDate: date, lastMatchedDate: date, matchCount: 1 },
    chartPattern: {
      family,
      confidence: 80,
      patternEndDate: date,
      supportLevel: 100,
      resistanceLevel: 110,
      geometry: family === 'neutral-bilateral'
        ? { family: 'range', zones: [{ id: 'range', startDate: date, endDate: date, low: 100, high: 110, role: 'pattern-span' }] }
        : { family: 'double-top-bottom' },
    },
  };
}

function latestOnlyResult(): ScannerResult {
  return {
    ...historicalResult('range', '2026-01-12'),
    history: undefined,
  };
}
