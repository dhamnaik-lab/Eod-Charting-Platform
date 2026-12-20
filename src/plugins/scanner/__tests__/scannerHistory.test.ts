import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EodRow, Watchlist } from '@/platform';
import { pluginHost } from '@/plugins/hostRuntime';
import { loadCompleteChartHistory } from '@/features/chartPatterns/scanService';
import { canRunNatively } from '@/features/scanner/nativeScannerRun';
import {
  DEFAULT_LOOKBACK_BARS,
  estimateHistoricalEndpointsForLookback,
  getLookbackPresetValue,
  isHistoricalSearchMode,
  parseLookbackBars,
  parseLookbackDraft,
  parseLookbackPresetSelection,
  parseLookbackSelection,
  resolveScannerSearchMode,
  resolveScannerTargets,
} from '@/plugins/scanner/scannerRunConfig';
import { runCoreEodScannerBatch } from '@/plugins/scanner/scannerRunner';
import { evaluateChartPatterns } from '@/features/chartPatterns/evaluation';
import { mapEodRowsToScannerBars } from '@/plugins/scanner/types';

function makeRows(count: number): EodRow[] {
  return Array.from({ length: count }, (_, index) => ({
    date: `2020-${String(index + 1).padStart(5, '0')}`,
    open: index + 1,
    high: index + 2,
    low: index,
    close: index + 1.5,
    volume: 1000 + index,
  }));
}

function makeRangeRows(count = 25): EodRow[] {
  return Array.from({ length: count }, (_, index) => {
    const high = index % 5 === 0 ? 110 : 106 + (index % 3);
    const low = index % 4 === 0 ? 100 : 101 + (index % 2);
    return {
      date: `2027-02-${String(index + 1).padStart(2, '0')}`,
      open: 104,
      high,
      low,
      close: 105,
      volume: 1000,
    };
  });
}

describe('scanner history and scope', () => {
  it('defaults to 800 bars and keeps numeric lookback input unbounded', () => {
    expect(DEFAULT_LOOKBACK_BARS).toBe(800);
    expect(parseLookbackBars('800')).toBe(800);
    expect(parseLookbackBars('2400')).toBe(2400);
    expect(parseLookbackBars('not-a-number')).toBe(800);
    expect(parseLookbackBars('')).toBe(800);
    expect(parseLookbackBars('   ', 250)).toBe(250);
    expect(parseLookbackBars('10')).toBe(20);
  });

  it('allows partial lookback edits without snapping to 20 until committed', () => {
    expect(parseLookbackDraft('')).toBeNull();
    expect(parseLookbackDraft('1')).toBeNull();
    expect(parseLookbackDraft('19')).toBeNull();
    expect(parseLookbackDraft('20')).toBe(20);
    expect(parseLookbackDraft('100')).toBe(100);
    expect(parseLookbackDraft('5001')).toBe(5001);
  });

  it('represents All history explicitly and does not truncate it', () => {
    expect(parseLookbackSelection('all', '800')).toBeNull();
    const rows = makeRows(1200);
    expect(mapEodRowsToScannerBars('NIFTY500', rows, 800)).toHaveLength(800);
    expect(mapEodRowsToScannerBars('NIFTY500', rows, null)).toHaveLength(1200);
  });

  it('maps lookback presets, decoupled search modes, and bounded historical endpoint estimates (ACP-02C)', () => {
    expect(getLookbackPresetValue(250)).toBe('250');
    expect(getLookbackPresetValue(800)).toBe('800');
    expect(getLookbackPresetValue(2000)).toBe('2000');
    expect(getLookbackPresetValue(500)).toBe('custom');
    expect(getLookbackPresetValue(null)).toBe('all');

    expect(parseLookbackPresetSelection('250', '800')).toBe(250);
    expect(parseLookbackPresetSelection('2000', '800')).toBe(2000);
    expect(parseLookbackPresetSelection('custom', '600')).toBe(600);
    expect(parseLookbackPresetSelection('all', '800')).toBeNull();

    expect(isHistoricalSearchMode('latest')).toBe(false);
    expect(isHistoricalSearchMode('historical')).toBe(true);
    expect(resolveScannerSearchMode('historical', 250)).toBe('historical');
    expect(resolveScannerSearchMode('latest', null)).toBe('latest');
    expect(resolveScannerSearchMode(undefined, null)).toBe('historical');
    expect(resolveScannerSearchMode(undefined, 800)).toBe('latest');

    // Bounded historical estimate caps sample bars by lookbackBars
    expect(estimateHistoricalEndpointsForLookback(5000, 250, 10)).toBe((250 - 19) * 10);
    expect(estimateHistoricalEndpointsForLookback(5000, null, 2)).toBe((5000 - 19) * 2);
    expect(estimateHistoricalEndpointsForLookback(100, 800, 3)).toBe((100 - 19) * 3);

    // Native Rust scanner supports bounded historical chart-pattern scans directly
    expect(canRunNatively(['chart_rectangle_range'], undefined, true, 250)).toBe(true);
    expect(canRunNatively(['chart_rectangle_range'], undefined, true, 800)).toBe(true);
    expect(canRunNatively(['chart_rectangle_range'], undefined, false, null)).toBe(true);
  });

  it('supports bounded historical pattern scans and latest-only full-history scans independently (ACP-02C)', async () => {
    const rows = makeRangeRows(60);
    const getEodData = vi.fn().mockResolvedValue({
      requestedSymbol: 'RANGE',
      requestedExchange: 'NSE',
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      instrument: null,
      bars: rows,
      events: [],
    });

    // Bounded 30-bar lookback + Historical search mode returns grouped historical episodes only within the last 30 bars
    const boundedHistorical = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [{ symbol: 'RANGE', exchange: 'NSE' }],
        scannerIds: ['chart_rectangle_range'],
        lookbackBars: 30,
        evaluateHistory: true,
      },
    );
    const earliestAllowedDate = rows[rows.length - 30]!.date;
    expect(boundedHistorical.results.length).toBeGreaterThan(0);
    expect(boundedHistorical.results.every((result) => Boolean(result.history))).toBe(true);
    expect(boundedHistorical.results.every((result) => result.date >= earliestAllowedDate)).toBe(true);

    // All history (lookbackBars: null) + Latest-only search mode evaluates only the latest bar without history grouping
    const fullHistoryLatestOnly = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [{ symbol: 'RANGE', exchange: 'NSE' }],
        scannerIds: ['chart_rectangle_range'],
        lookbackBars: null,
        evaluateHistory: false,
      },
    );
    expect(fullHistoryLatestOnly.results.every((result) => result.history === undefined)).toBe(true);
    expect(
      fullHistoryLatestOnly.results.every((result) => result.date === rows[rows.length - 1]!.date),
    ).toBe(true);
  });

  it.each([0, 1, 2])(
    'requires two completed bars for core batch matches (%i provided)',
    async (count) => {
      const bars: EodRow[] = [
        { date: '2026-01-01', open: 100, high: 110, low: 90, close: 100, volume: 1000 },
        { date: '2026-01-02', open: 100, high: 110, low: 90, close: 109, volume: 1000 },
      ];
      const getEodData = vi.fn().mockResolvedValue({
        requestedSymbol: 'TEST',
        requestedExchange: 'NSE',
        adjusted: false,
        includeDividendAdjustments: false,
        includeRightsAdjustments: false,
        instrument: null,
        bars: count === 0 ? [] : bars.slice(-count),
        events: [],
      });

      const result = await runCoreEodScannerBatch(
        { getEodData },
        {
          targets: [{ symbol: 'TEST', exchange: 'NSE' }],
          scannerIds: ['close_near_high'],
          lookbackBars: 20,
        },
      );

      expect(result.scannedSymbols).toBe(1);
      expect(result.results).toHaveLength(count === 2 ? 1 : 0);
      expect(result.errors).toEqual(
        count < 2 ? ['NSE:TEST has fewer than 2 completed bars.'] : [],
      );
      if (count === 2) {
        expect(result.results[0]?.scannerId).toBe('close_near_high');
      }
      expect(getEodData).toHaveBeenCalledTimes(1);
    },
  );

  it('returns the complete selected watchlist without a replacement cap', async () => {
    const watchlist: Watchlist = {
      id: 1,
      name: 'Nifty 500',
      items: Array.from({ length: 500 }, (_, index) => ({
        symbol: `SYM${index + 1}`,
        exchange: 'NSE',
        name: `Symbol ${index + 1}`,
      })),
    };
    const listSymbols = vi.fn();
    const targets = await resolveScannerTargets(
      { listSymbols },
      {
        exchange: 'NSE',
        universeSource: 'watchlists',
        activeInstrument: null,
        selectedWatchlists: [watchlist],
        maxSymbols: 1,
      },
    );

    expect(targets).toHaveLength(500);
    expect(targets[0]?.symbol).toBe('SYM1');
    expect(targets[499]?.symbol).toBe('SYM500');
    expect(listSymbols).not.toHaveBeenCalled();
  });

  it('loads complete individual-chart history through getEodData', async () => {
    const getEodData = vi.fn().mockResolvedValue({
      requestedSymbol: 'ABC',
      requestedExchange: 'NSE',
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      instrument: null,
      bars: makeRows(1200),
      events: [],
    });

    const bars = await loadCompleteChartHistory(
      { getEodData },
      { exchange: 'NSE', symbol: 'ABC' },
    );

    expect(getEodData).toHaveBeenCalledWith({ symbol: 'ABC', exchange: 'NSE' });
    expect(bars).toHaveLength(1200);
    expect(bars[0]?.date).toBe('2020-00001');
    expect(bars[1199]?.date).toBe('2020-01200');
  });

  it('reports progress and stops between symbols when cancellation is requested', async () => {
    const progress: string[] = [];
    const getEodData = vi.fn().mockResolvedValue({
      requestedSymbol: 'ABC',
      requestedExchange: 'NSE',
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      instrument: null,
      bars: makeRows(2),
      events: [],
    });

    const output = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [
          { symbol: 'ABC', exchange: 'NSE' },
          { symbol: 'DEF', exchange: 'NSE' },
        ],
        scannerIds: [],
        lookbackBars: DEFAULT_LOOKBACK_BARS,
        shouldCancel: () => progress.length > 0,
        onProgress: ({ symbol }) => progress.push(symbol),
      },
    );

    expect(output.cancelled).toBe(true);
    expect(output.scannedSymbols).toBe(1);
    expect(progress).toEqual(['ABC']);
    expect(getEodData).toHaveBeenCalledTimes(1);
  });

  it('evaluates All history as grouped chart-pattern episodes instead of latest-bar-only results', async () => {
    const streamedResults: number[] = [];
    const getEodData = vi.fn().mockResolvedValue({
      requestedSymbol: 'RANGE',
      requestedExchange: 'NSE',
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      instrument: null,
      bars: makeRangeRows(),
      events: [],
    });

    const output = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [{ symbol: 'RANGE', exchange: 'NSE' }],
        scannerIds: ['chart_rectangle_range'],
        lookbackBars: null,
        evaluateHistory: true,
        onResultChunk: (chunk) => streamedResults.push(chunk.length),
      },
    );

    expect(output.results).not.toHaveLength(0);
    expect(output.results.every((result) => result.history?.firstMatchedDate === result.date)).toBe(true);
    expect(output.results.some((result) => (result.history?.matchCount ?? 0) > 1)).toBe(true);
    expect(output.results.some((result) => result.history?.lastMatchedDate !== result.date)).toBe(true);
    expect(streamedResults.reduce((total, count) => total + count, 0)).toBe(output.results.length);
  });

  it('keeps responsive and fast chart-pattern evaluation results equivalent', async () => {
    const input = {
      target: { symbol: 'RANGE', exchange: 'NSE' },
      bars: mapEodRowsToScannerBars('RANGE', makeRangeRows(60), null),
      scannerIds: ['chart_rectangle_range'],
      evaluateHistory: true,
    };

    const responsive = await evaluateChartPatterns({ ...input, executionMode: 'responsive' });
    const fast = await evaluateChartPatterns({ ...input, executionMode: 'fast' });

    expect(normalizeResults(responsive.historicalResults)).toEqual(normalizeResults(fast.historicalResults));
    expect(normalizeResults(responsive.latestResults)).toEqual(normalizeResults(fast.latestResults));
  });

  it('cancels a responsive active-history calculation without scanning the next symbol', async () => {
    let cancel = false;
    const getEodData = vi.fn().mockResolvedValue({
      requestedSymbol: 'RANGE',
      requestedExchange: 'NSE',
      adjusted: false,
      includeDividendAdjustments: false,
      includeRightsAdjustments: false,
      instrument: null,
      bars: makeRangeRows(60),
      events: [],
    });

    const output = await runCoreEodScannerBatch(
      { getEodData },
      {
        targets: [
          { symbol: 'RANGE', exchange: 'NSE' },
          { symbol: 'NEXT', exchange: 'NSE' },
        ],
        scannerIds: ['chart_rectangle_range'],
        lookbackBars: null,
        evaluateHistory: true,
        executionMode: 'responsive',
        shouldCancel: () => cancel,
        onProgress: ({ historyCompleted }) => {
          if (historyCompleted && historyCompleted >= 25) cancel = true;
        },
      },
    );

    expect(output.cancelled).toBe(true);
    expect(output.scannedSymbols).toBe(1);
    expect(getEodData).toHaveBeenCalledTimes(1);
  });
});

function normalizeResults(results: Array<{ scannerId: string; date: string; history?: { matchCount: number; lastMatchedDate: string } }>) {
  return results.map((result) => ({
    scannerId: result.scannerId,
    date: result.date,
    matchCount: result.history?.matchCount,
    lastMatchedDate: result.history?.lastMatchedDate,
  }));
}

afterEach(async () => {
  await pluginHost.unregister('scanner-history-series-profile-test');
});

it('rejects blank exchange before either broad or empty scanner lookup', async () => {
  const listSymbols = vi.fn().mockResolvedValue([]);
  for (const universeSource of ['symbol-list', 'watchlists'] as const) {
    await expect(resolveScannerTargets({ listSymbols }, {
      exchange: '  ', universeSource, activeInstrument: null, selectedWatchlists: [], maxSymbols: 50,
    })).rejects.toThrow(/exchange/i);
  }
  expect(listSymbols).not.toHaveBeenCalled();
});

it('routes symbol-list seriesFilter through ExchangeProfile defaultScannerSeriesFilter', async () => {
  const listSymbols = vi.fn().mockResolvedValue([]);
  await resolveScannerTargets({ listSymbols }, {
    exchange: 'NSE', universeSource: 'symbol-list', activeInstrument: null, selectedWatchlists: [], maxSymbols: 50,
  });
  expect(listSymbols.mock.calls[0]![0].seriesFilter).toBe('nseEquity');

  await resolveScannerTargets({ listSymbols }, {
    exchange: 'CRYPTO', universeSource: 'symbol-list', activeInstrument: null, selectedWatchlists: [], maxSymbols: 50,
  });
  expect(listSymbols.mock.calls[1]![0].seriesFilter).toBe('all');

  pluginHost.register({
    manifest: {
      id: 'scanner-history-series-profile-test',
      name: 'Scanner History Series Test',
      version: '1.0.0',
      type: 'ui-window',
      status: 'bundled',
      description: 'Test defaultScannerSeriesFilter',
      capabilities: [],
    },
    externalLoadingSupported: false,
    defaultEnabled: true,
    instance: {
      onload: (ctx) => {
        ctx.registerExchangeProfile({
          exchange: 'CUSTOM_EQ',
          label: 'Custom EQ',
          defaultScannerSeriesFilter: 'nseSme',
        });
      },
    },
  });
  await pluginHost.startPlugin('scanner-history-series-profile-test');

  await resolveScannerTargets({ listSymbols }, {
    exchange: 'CUSTOM_EQ', universeSource: 'symbol-list', activeInstrument: null, selectedWatchlists: [], maxSymbols: 50,
  });
  expect(listSymbols.mock.calls[2]![0].seriesFilter).toBe('nseSme');
});
