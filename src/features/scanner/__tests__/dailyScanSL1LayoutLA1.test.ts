import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PatternChartCardGrid } from '@/components/PatternChartCardGrid';
import {
  DAILY_SCAN_MAX_SYMBOLS,
  DAILY_SCAN_SYMBOL_LIST_LIMIT,
  PATTERN_CARD_MIN_WIDTH,
  capDailyScanTargets,
  formatDailyScanSummary,
  formatDailyWholeExchangeLabel,
  normalizePatternCardSize,
  sortResultsForCards,
} from '@/features/scanner/dailyScan';
import type { ScannerResult } from '@/features/scanner/types';
import { NATIVE_SCAN_LIMITS } from '@/platform/nativeScanContract';

const stageCounts = {
  total: 3, forming: 1, nearBreakout: 1, freshBreakout: 1, retest: 0, targetReached: 0, failedExpired: 0,
};

function result(symbol: string, quality: number | null): ScannerResult {
  return {
    symbol,
    exchange: 'NSE',
    scannerId: quality === null ? 'high_52w' : 'chart_rectangle_range',
    scannerName: quality === null ? '52-Week High' : 'Rectangle / Range',
    categoryId: 'test',
    categoryName: 'Test',
    date: '2026-12-11',
    matched: true,
    direction: 'bullish',
    score: quality ?? 50,
    generatedAt: '2026-12-11T00:00:00.000Z',
    ...(quality === null
      ? {}
      : {
          chartPattern: {
            family: 'continuation' as const,
            confidence: 68,
            qualityScore: quality,
            patternEndDate: '2026-12-11',
          },
        }),
  };
}

describe('SL-1: a whole-exchange Daily Scan covers every symbol', () => {
  it('caps only at the native explicit-target limit and reports the cut', () => {
    expect(DAILY_SCAN_MAX_SYMBOLS).toBe(NATIVE_SCAN_LIMITS.maxExplicitTargets);
    expect(DAILY_SCAN_SYMBOL_LIST_LIMIT).toBe(50_000);
    const nse = Array.from({ length: 3325 }, (_, i) => i);
    expect(capDailyScanTargets(nse)).toEqual({ targets: nse, totalAvailable: 3325, truncated: false });
    const big = Array.from({ length: 6000 }, (_, i) => i);
    const capped = capDailyScanTargets(big);
    expect(capped.targets).toHaveLength(DAILY_SCAN_MAX_SYMBOLS);
    expect(capped.totalAvailable).toBe(6000);
    expect(capped.truncated).toBe(true);
  });

  it('labels the Scan option with the real symbol count', () => {
    expect(formatDailyWholeExchangeLabel(null)).toBe('Whole exchange (all symbols)');
    expect(formatDailyWholeExchangeLabel(3325)).toBe('Whole exchange (3,325 symbols)');
    expect(formatDailyWholeExchangeLabel(22742)).toBe('Whole exchange (first 5,000 of 22,742 symbols)');
  });

  it('says so in the summary when the scan was cut short, and not otherwise', () => {
    const cut = formatDailyScanSummary({ symbolCount: 5000, totalSymbols: 22742, stageCounts, alertCount: 0 });
    expect(cut).toContain('Daily Scan: 5,000 of 22,742 symbols,');
    expect(cut).toContain('Scanned only the first 5,000 of 22,742 symbols (alphabetical)');
    const full = formatDailyScanSummary({ symbolCount: 3325, totalSymbols: 3325, stageCounts, alertCount: 0 });
    expect(full).toBe('Daily Scan: 3,325 symbols, 1 forming, 1 near breakout, 1 fresh breakout, 0 alerts.');
  });

  it('wires the uncapped listing into the Daily Scan only', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    const run = source.slice(source.indexOf('const handleRun = async'), source.indexOf('const handleRunAlertScan = async'));
    expect(run).toContain("const dailyWholeExchange = Boolean(daily) && universeSource === 'symbol-list';");
    // SL-2: the whole-exchange listing now comes from listDailyScanUniverse (limit 50,000).
    expect(run).toContain('const dailyUniverse = dailyWholeExchange ? await listDailyScanUniverse(api, exchange) : null;');
    expect(run).toContain('capDailyScanTargets(listedTargets)');
    expect(run).toContain('totalSymbols: dailyTargetCap.totalAvailable');
    expect(source).toContain('{formatDailyWholeExchangeLabel(dailyExchangeSymbolCount)}');
    expect(source).not.toContain('Whole exchange (up to {maxSymbols} symbols)');
  });
});

describe('LA-1: compact results layout', () => {
  it('orders cards best quality first, with non-pattern results last', () => {
    const ordered = sortResultsForCards([
      result('AAREY', null),
      result('ACE', 76),
      result('BIKAJI', 82),
      result('ABB', null),
      result('ZEN', 82),
    ]);
    expect(ordered.map((item) => item.symbol)).toEqual(['BIKAJI', 'ZEN', 'ACE', 'AAREY', 'ABB']);
  });

  it('offers small, medium and large cards', () => {
    expect(PATTERN_CARD_MIN_WIDTH).toEqual({ small: 240, medium: 300, large: 380 });
    expect(normalizePatternCardSize('large')).toBe('large');
    expect(normalizePatternCardSize('huge')).toBe('medium');
    const markup = renderToStaticMarkup(createElement(PatternChartCardGrid, {
      results: [result('ACE', 76)],
      totalUnfilteredCount: 1,
      barsMap: new Map(),
      page: 1,
      pageSize: 12,
      getResultKey: (item: ScannerResult) => item.symbol,
      onPageChange: () => {},
      onPageSizeChange: () => {},
      onOpenChart: () => {},
      cardMinWidth: 380,
    }));
    expect(markup).toContain('minmax(380px, 1fr)');
  });

  it('keeps the results controls compact', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    expect(source).toContain('data-testid="scanner-results-filters"');
    expect(source).toContain("Filters{activeResultFilterCount > 0 ? ` (${activeResultFilterCount})` : ''}");
    expect(source).toContain('data-testid="scanner-card-size-toggle"');
    expect(source).toContain('results={cardResults}');
    expect(source).toContain('cardMinWidth={PATTERN_CARD_MIN_WIDTH[cardSize]}');
    expect(source).toContain('<div style={resultsToolsRowStyle}>');
    // The filters stay inside the dropdown, between its summary and the Reset button.
    const filtersStart = source.indexOf('data-testid="scanner-results-filters"');
    const reset = source.indexOf('data-testid="scanner-reset-filters-button"');
    const recency = source.indexOf('data-testid="scanner-recency-filter"');
    expect(recency).toBeGreaterThan(filtersStart);
    expect(reset).toBeGreaterThan(recency);
  });
});
