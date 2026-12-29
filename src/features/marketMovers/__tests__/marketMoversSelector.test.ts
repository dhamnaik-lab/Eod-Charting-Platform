import { describe, expect, it } from 'vitest';
import type { MarketMoverSummaryRow, MarketMoversSummaryResult } from '@/platform';
import {
  buildMoversTabTitle,
  formatCompactTurnover,
  getOpenAsTabTooltip,
  selectMarketMoversView,
} from '../marketMoversSelector';
import type { MarketMoversFilterSettings } from '../marketMoversTypes';

function makeRow(overrides: Partial<MarketMoverSummaryRow> & { symbol: string; exchange: string }): MarketMoverSummaryRow {
  return {
    name: overrides.symbol,
    series: 'EQ',
    isIndex: false,
    tradingDate: '2026-11-16',
    close: 100,
    previousClose: 95,
    absoluteChange: 5,
    changePercent: (5 / 95) * 100,
    volume: 50_000,
    turnover: 5_000_000,
    averageVolume20: 20_000,
    volumeRatio20: 2.5,
    change5dPercent: 4,
    change20dPercent: 10,
    high52w: null,
    low52w: null,
    is52wHigh: false,
    is52wLow: false,
    isBuiltDaily: false,
    ...overrides,
  };
}

function makeSummary(rows: MarketMoverSummaryRow[]): MarketMoversSummaryResult {
  return {
    requestId: 'req-1',
    cacheHit: false,
    durationMs: 12,
    databaseIdentity: 'db',
    databaseRevision: 'rev-1',
    basis: 'adjusted',
    asOfDate: '2026-11-16',
    latestDatabaseDate: '2026-11-16',
    commonDateSymbolCount: rows.length,
    commonDateCoveragePercent: 100,
    coverageWarning: null,
    incompleteUniverseWarning: null,
    targetSymbolCount: rows.length,
    fetchedSymbolCount: rows.length,
    failedSymbolCount: 0,
    insufficientHistoryCount: 0,
    staleSymbolCount: 0,
    invalidMetricsCount: 0,
    breadth: { advances: 0, declines: 0, unchanged: 0 },
    rows,
    fetchFailureMessages: [],
  };
}

const baseFilters: MarketMoversFilterSettings = {
  exchange: 'all',
  universeScope: 'all-equity',
  series: null,
  resultCount: 10,
  minPrice: 10,
  maxPrice: null,
  minVolume: 1_000,
  minTurnover: 0,
  hideExtremeMoves: false,
  searchQuery: '',
};

describe('marketMoversSelector', () => {
  it('filters gainers, losers, volumeSurge, and mostActive synchronously in memory', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'GAIN', exchange: 'NASDAQ', series: 'COMMON', close: 200, changePercent: 12, volume: 10_000, turnover: 2_000_000, volumeRatio20: 3.0 }),
      makeRow({ symbol: 'LOSE', exchange: 'NASDAQ', series: 'COMMON', close: 50, changePercent: -8, volume: 200_000, turnover: 10_000_000, volumeRatio20: 1.2 }),
      makeRow({ symbol: 'EXTREME', exchange: 'NASDAQ', series: 'COMMON', close: 20, changePercent: 65, volume: 15_000, turnover: 300_000, volumeRatio20: 2.0 }),
      makeRow({ symbol: 'NDX', exchange: 'NASDAQ_INDEX', series: 'INDEX', isIndex: true, close: 20000, changePercent: 1.5, volume: 0, turnover: 0, volumeRatio20: null }),
    ]);

    const view = selectMarketMoversView(summary, baseFilters);
    expect(view.gainers.map((r) => r.symbol)).toEqual(['EXTREME', 'GAIN']);
    expect(view.gainers[0]!.isExtremeMove).toBe(true);
    expect(view.gainers[1]!.isExtremeMove).toBe(false);
    expect(view.losers.map((r) => r.symbol)).toEqual(['LOSE']);
    expect(view.volumeSurge.map((r) => r.symbol)).toEqual(['GAIN', 'EXTREME']);
    expect(view.mostActive.map((r) => r.symbol)).toEqual(['LOSE', 'GAIN', 'EXTREME']);
    expect(view.breadth).toEqual({ advances: 2, declines: 1, unchanged: 0 });
  });

  it('hides extreme moves (>= 50%) when hideExtremeMoves is true', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'UP60', exchange: 'NASDAQ', series: 'COMMON', changePercent: 60 }),
      makeRow({ symbol: 'DN50', exchange: 'NASDAQ', series: 'COMMON', changePercent: -50 }),
      makeRow({ symbol: 'NORM', exchange: 'NASDAQ', series: 'COMMON', changePercent: 4.5 }),
    ]);
    const view = selectMarketMoversView(summary, { ...baseFilters, hideExtremeMoves: true });
    expect(view.gainers.map((r) => r.symbol)).toEqual(['NORM']);
    expect(view.losers).toEqual([]);
    expect(view.exclusionReasonCounts.extremeMove).toBe(2);
  });

  it('auto-bypasses minVolume and minTurnover for indices scope', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'NIFTY50', exchange: 'NSE_INDEX', series: 'INDEX', isIndex: true, close: 25000, changePercent: 1.2, volume: 0, turnover: 0 }),
      makeRow({ symbol: 'INFY', exchange: 'NSE', series: 'EQ', isIndex: false, close: 1800, changePercent: 2.0, volume: 500_000, turnover: 900_000_000 }),
    ]);
    const view = selectMarketMoversView(summary, {
      ...baseFilters,
      universeScope: 'indices',
      minVolume: 1_000_000,
      minTurnover: 1_000_000,
    });
    expect(view.gainers.map((r) => r.symbol)).toEqual(['NIFTY50']);
  });

  it('filters by watchlist membership, maxPrice, minTurnover, and searchQuery', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'AAPL', exchange: 'NASDAQ', name: 'Apple Inc', series: 'COMMON', close: 200, turnover: 5_000_000 }),
      makeRow({ symbol: 'MSFT', exchange: 'NASDAQ', name: 'Microsoft Corp', series: 'COMMON', close: 450, turnover: 9_000_000 }),
      makeRow({ symbol: 'PENNY', exchange: 'NASDAQ', name: 'Penny Co', series: 'COMMON', close: 12, turnover: 100 }),
    ]);
    const members = new Set(['NASDAQ:AAPL', 'NASDAQ:MSFT']);
    const view = selectMarketMoversView(
      summary,
      {
        ...baseFilters,
        universeScope: 'watchlist:1',
        maxPrice: 300,
        minTurnover: 1_000_000,
        searchQuery: 'app',
      },
      members,
    );
    expect(view.gainers.map((r) => r.symbol)).toEqual(['AAPL']);
  });

  it('applies ExchangeProfile default series filters for NSE all-equity and overrides when explicit', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'EQSYM', exchange: 'NSE', series: 'EQ', changePercent: 3 }),
      makeRow({ symbol: 'SMESYM', exchange: 'NSE', series: 'SM', changePercent: 4 }),
      makeRow({ symbol: 'BONDSYM', exchange: 'NSE', series: 'GB', changePercent: 5 }),
    ]);
    const defaultView = selectMarketMoversView(summary, { ...baseFilters, exchange: 'NSE' });
    expect(defaultView.gainers.map((r) => r.symbol)).toEqual(['SMESYM', 'EQSYM']);

    const explicitView = selectMarketMoversView(summary, {
      ...baseFilters,
      exchange: 'NSE',
      series: ['GB'],
    });
    expect(explicitView.gainers.map((r) => r.symbol)).toEqual(['BONDSYM']);
  });

  it('excludes zero-turnover rows from mostActive and applies exact tie-breakers', () => {
    const summary = makeSummary([
      makeRow({ symbol: 'G1', exchange: 'NASDAQ', series: 'COMMON', changePercent: 5, absoluteChange: 2, volume: 2000, turnover: 50_000 }),
      makeRow({ symbol: 'G2', exchange: 'NASDAQ', series: 'COMMON', changePercent: 5, absoluteChange: 4, volume: 1500, turnover: 40_000 }),
      makeRow({ symbol: 'ZERO', exchange: 'NASDAQ', series: 'COMMON', changePercent: 1, absoluteChange: 1, volume: 1000, turnover: 0 }),
    ]);
    const view = selectMarketMoversView(summary, baseFilters);
    expect(view.gainers.map((r) => r.symbol)).toEqual(['G2', 'G1', 'ZERO']);
    expect(view.mostActive.map((r) => r.symbol)).toEqual(['G1', 'G2']);
    expect(view.breadth).toEqual({ advances: 3, declines: 0, unchanged: 0 });
  });

  it('formats compact turnover per exchange profile and builds dynamic tab titles/tooltips', () => {
    expect(formatCompactTurnover(452_000_000, 'NSE')).toBe('₹45.20 Cr');
    expect(formatCompactTurnover(12_400_000, 'NASDAQ')).toBe('$12.40M');
    expect(formatCompactTurnover(Number.NaN, 'NASDAQ')).toBe('—');

    expect(buildMoversTabTitle('gainers', 'NSE')).toBe('Top Gainers (NSE)');
    expect(buildMoversTabTitle('losers', 'all')).toBe('Top Losers');
    expect(buildMoversTabTitle('volume', 'NASDAQ')).toBe('Volume Surge (NASDAQ)');
    expect(buildMoversTabTitle('turnover', 'all')).toBe('Most Active');
    expect(buildMoversTabTitle('high52w', 'NSE')).toBe('52W Highs (NSE)');
    expect(buildMoversTabTitle('low52w', 'all')).toBe('52W Lows');

    expect(getOpenAsTabTooltip(0, 9)).toBe('No qualifying symbols to open.');
    expect(getOpenAsTabTooltip(5, 9)).toBe('Opens these symbols as charts of one new tab');
    expect(getOpenAsTabTooltip(12, 9)).toBe('Opens the first 9 symbols as charts of one new tab');
  });

  it('filters exact 52W High / Low hits and sorts by % change descending / ascending', () => {
    const summary = makeSummary([
      makeRow({
        symbol: 'HI_FAST',
        exchange: 'NASDAQ',
        series: 'COMMON',
        changePercent: 9,
        high52w: 210,
        low52w: 110,
        is52wHigh: true,
        is52wLow: false,
      }),
      makeRow({
        symbol: 'HI_SLOW',
        exchange: 'NASDAQ',
        series: 'COMMON',
        changePercent: 2,
        high52w: 150,
        low52w: 90,
        is52wHigh: true,
        is52wLow: false,
      }),
      makeRow({
        symbol: 'LO_DEEP',
        exchange: 'NASDAQ',
        series: 'COMMON',
        changePercent: -8,
        high52w: 180,
        low52w: 75,
        is52wHigh: false,
        is52wLow: true,
      }),
      makeRow({
        symbol: 'LO_MILD',
        exchange: 'NASDAQ',
        series: 'COMMON',
        changePercent: -2,
        high52w: 120,
        low52w: 60,
        is52wHigh: false,
        is52wLow: true,
      }),
      makeRow({
        symbol: 'IPO_SHORT',
        exchange: 'NASDAQ',
        series: 'COMMON',
        changePercent: 25,
        high52w: null,
        low52w: null,
        is52wHigh: false,
        is52wLow: false,
      }),
    ]);

    const view = selectMarketMoversView(summary, baseFilters);
    expect(view.highs52w.map((r) => r.symbol)).toEqual(['HI_FAST', 'HI_SLOW']);
    expect(view.lows52w.map((r) => r.symbol)).toEqual(['LO_DEEP', 'LO_MILD']);
  });
});
