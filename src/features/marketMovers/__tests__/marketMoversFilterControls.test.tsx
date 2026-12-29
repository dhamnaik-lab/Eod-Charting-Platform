import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MarketMoversSummaryResult } from '@/platform';
import {
  MarketMoversBasisToggle,
  MarketMoversFilterControls,
  buildMarketMoversExchangeOptions,
  clampFloatingPosition,
  formatMarketMoversAllExchangesLabel,
  formatMarketMoversExchangeLabel,
  normalizeMarketMoversFilterDraft,
  resolveMarketMoversExchangeSelection,
  type MarketMoversFilterDraft,
} from '../MarketMoversFilterControls';
import { MarketMoversFullView } from '../MarketMoversFullView';
import { MarketMoversPanel } from '../MarketMoversPanel';
import { useMarketMoversStore } from '../marketMoversStore';
import type { MarketMoversFilterSettings } from '../marketMoversTypes';

vi.mock('../useDailyMarketMovers', () => ({
  useDailyMarketMovers: () => useMarketMoversStore.getState(),
  useMarketMoversProgress: () => useMarketMoversStore.getState().progress,
}));

const originalState = useMarketMoversStore.getState();
afterEach(() => useMarketMoversStore.setState(originalState, true));

const baseSettings: MarketMoversFilterSettings = {
  exchange: 'NSE',
  universeScope: 'all-equity',
  series: null,
  resultCount: 10,
  minPrice: 10,
  maxPrice: null,
  minVolume: 10_000,
  minTurnover: 0,
  hideExtremeMoves: false,
  searchQuery: '',
};

const draft: MarketMoversFilterDraft = {
  minPrice: '10',
  maxPrice: '',
  minVolume: '10000',
  minTurnover: '0',
  seriesText: '',
  hideExtremeMoves: false,
};

describe('Market Movers controls parity & Phase 1 UX fixes', () => {
  it('renders data-only filter fields including minTurnover and extreme-move guard', () => {
    const markup = renderToStaticMarkup(
      <MarketMoversFilterControls
        draft={draft}
        onDraftChange={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(markup).toContain('Minimum close price');
    expect(markup).toContain('Maximum close price');
    expect(markup).toContain('Minimum volume');
    expect(markup).toContain('Minimum turnover');
    expect(markup).toContain('Hide extreme moves');
    expect(markup).not.toContain('corporate actions');
    expect(markup).toContain('>Cancel</button>');
    expect(markup).toContain('>Apply</button>');
  });

  it('normalizes string-backed draft values cleanly without snapping blank fields unexpectedly', () => {
    expect(
      normalizeMarketMoversFilterDraft({
        minPrice: '-25',
        maxPrice: '500.5',
        minVolume: '102.9',
        minTurnover: '250000',
        seriesText: ' eq, be , eq ',
        hideExtremeMoves: true,
      }),
    ).toEqual({
      minPrice: 0,
      maxPrice: 500.5,
      minVolume: 102,
      minTurnover: 250000,
      series: ['EQ', 'BE'],
      hideExtremeMoves: true,
    });
    expect(
      normalizeMarketMoversFilterDraft({
        minPrice: '',
        maxPrice: '',
        minVolume: '',
        minTurnover: 'bad',
        seriesText: '   ',
        hideExtremeMoves: false,
      }),
    ).toEqual({
      minPrice: 0,
      maxPrice: null,
      minVolume: 0,
      minTurnover: 0,
      series: null,
      hideExtremeMoves: false,
    });
  });

  it('clamps floating popovers and context menus inside the viewport', () => {
    expect(clampFloatingPosition(980, 780, 240, 300, 1000, 800)).toEqual({
      left: 752,
      top: 492,
    });
    expect(clampFloatingPosition(-20, -10, 240, 300, 1000, 800)).toEqual({
      left: 8,
      top: 8,
    });
  });

  it('renders Adj / Raw basis toggle', () => {
    const markup = renderToStaticMarkup(
      <MarketMoversBasisToggle basis="adjusted" onChange={vi.fn()} />,
    );
    expect(markup).toContain('Adj');
    expect(markup).toContain('Raw');
    expect(markup).toContain('aria-pressed="true"');
  });

  it('renders both coverageWarning and incompleteUniverseWarning when both exist', () => {
    const rawSummary: MarketMoversSummaryResult = {
      requestId: 'r1',
      cacheHit: false,
      durationMs: 5,
      databaseIdentity: 'db',
      databaseRevision: 'rev',
      basis: 'adjusted',
      asOfDate: '2026-11-16',
      latestDatabaseDate: '2026-11-16',
      commonDateSymbolCount: 1,
      commonDateCoveragePercent: 40,
      coverageWarning: 'Coverage is low (40%).',
      incompleteUniverseWarning: '3 symbols failed to read.',
      targetSymbolCount: 4,
      fetchedSymbolCount: 1,
      failedSymbolCount: 3,
      insufficientHistoryCount: 0,
      staleSymbolCount: 0,
      invalidMetricsCount: 0,
      breadth: { advances: 1, declines: 0, unchanged: 0 },
      rows: [
        {
          symbol: 'BIGMOVE',
          exchange: 'NASDAQ',
          name: 'Big Move',
          series: 'COMMON',
          isIndex: false,
          tradingDate: '2026-11-16',
          close: 160,
          previousClose: 100,
          absoluteChange: 60,
          changePercent: 60,
          volume: 50_000,
          turnover: 8_000_000,
          averageVolume20: 20_000,
          volumeRatio20: 2.5,
          change5dPercent: null,
          change20dPercent: null,
          high52w: 165,
          low52w: 90,
          is52wHigh: true,
          is52wLow: false,
          isBuiltDaily: false,
        },
      ],
      fetchFailureMessages: ['NASDAQ:BAD: corrupt file'],
    };
    useMarketMoversStore.setState({
      settings: { ...baseSettings, exchange: 'all' },
      rawSummary,
      status: 'ready',
    });
    const markup = renderToStaticMarkup(<MarketMoversFullView />);
    expect(markup).toContain('Coverage is low (40%).');
    expect(markup).toContain('3 symbols failed to read.');
    expect(markup).toContain('TOP GAINERS');
    expect(markup).toContain('TOP LOSERS');
    expect(markup).toContain('Volume surge');
    expect(markup).toContain('Most active (Turnover)');
    expect(markup).toContain('52W High / Low');
    expect(markup).toContain('>Turnover</th>');
    expect(markup).toContain('Open as tab');
    expect(markup).toContain('Market breadth:');
    expect(markup).toContain('Extreme 1-day move');

    const panelMarkup = renderToStaticMarkup(<MarketMoversPanel />);
    expect(panelMarkup).toContain('Gainers');
    expect(panelMarkup).toContain('Losers');
    expect(panelMarkup).toContain('Volume');
    expect(panelMarkup).toContain('Turnover');
    expect(panelMarkup).toContain('52W High');
    expect(panelMarkup).toContain('52W Low');
    expect(panelMarkup).toContain('grid-template-columns:repeat(3, minmax(0, 1fr))');
  });

  it('formats dynamic exchange labels without injecting ghost NSE/BSE or clearing selection on empty list', () => {
    expect(formatMarketMoversAllExchangesLabel([])).toBe('All Exchanges');
    expect(formatMarketMoversAllExchangesLabel(['NSE', 'BSE'])).toBe('NSE + BSE');
    expect(formatMarketMoversAllExchangesLabel(['NASDAQ', 'NYSE'])).toBe('NASDAQ + NYSE');
    expect(formatMarketMoversAllExchangesLabel(['NSE', 'BSE', 'NASDAQ'])).toBe('All Exchanges (3)');
    expect(formatMarketMoversAllExchangesLabel(['NASDAQ'])).toBe('All Exchanges');
    expect(formatMarketMoversExchangeLabel('NASDAQ', ['NSE', 'BSE'])).toBe('NASDAQ');
    expect(formatMarketMoversExchangeLabel('all')).toBe('All Exchanges');
    expect(buildMarketMoversExchangeOptions(['NSE', 'BSE'], 'NASDAQ')).toEqual(['NSE', 'BSE']);
    expect(buildMarketMoversExchangeOptions(['CRYPTO'], 'NSE')).toEqual(['CRYPTO']);
    expect(buildMarketMoversExchangeOptions([], 'NSE')).toEqual([]);
    expect(resolveMarketMoversExchangeSelection(['CRYPTO'], 'NSE')).toBe('all');
    expect(resolveMarketMoversExchangeSelection(['CRYPTO'], 'crypto')).toBe('CRYPTO');
    expect(resolveMarketMoversExchangeSelection([], 'NASDAQ')).toBe('NASDAQ');
  });
});
