import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MarketMoversFilterControls,
  buildMarketMoversExchangeOptions,
  formatMarketMoversAllExchangesLabel,
  formatMarketMoversExchangeLabel,
  normalizeMarketMoversFilterDraft,
  resolveMarketMoversExchangeSelection,
} from '../MarketMoversFilterControls';
import { MarketMoversFullView } from '../MarketMoversFullView';
import { useMarketMoversStore } from '../marketMoversStore';
import type { MarketMoversFilterSettings, MarketMoversSnapshot } from '../marketMoversTypes';

// React SSR reads Zustand's server snapshot, which is captured at store creation.
// For these static-markup branch assertions, read the fixture state explicitly.
vi.mock('../useDailyMarketMovers', () => ({
  useDailyMarketMovers: () => useMarketMoversStore.getState(),
}));

const originalState = useMarketMoversStore.getState();
afterEach(() => useMarketMoversStore.setState(originalState, true));

const draft: MarketMoversFilterSettings = {
  exchange: 'NSE',
  universeId: 'all-equity',
  resultCount: 10,
  minPrice: 10,
  minVolume: 10_000,
  excludeCorporateActionWarnings: false,
};

describe('F-30 Market Movers controls parity', () => {
  it('uses the same filter fields and actions for compact and expanded views', () => {
    const markup = renderToStaticMarkup(
      <MarketMoversFilterControls
        draftSettings={draft}
        onDraftSettingsChange={vi.fn()}
        onCancel={vi.fn()}
        onApply={vi.fn()}
      />,
    );
    expect(markup).toContain('Minimum close price');
    expect(markup).toContain('Minimum volume');
    expect(markup).toContain('Exclude warned corporate actions');
    expect(markup).toContain('>Cancel</button>');
    expect(markup).toContain('>Apply</button>');
  });

  it('normalizes minimum price, volume and corporate-action exclusions consistently', () => {
    expect(normalizeMarketMoversFilterDraft({
      ...draft,
      minPrice: -25,
      minVolume: 102.9,
      excludeCorporateActionWarnings: true,
    })).toEqual({
      minPrice: 0,
      minVolume: 102,
      excludeCorporateActionWarnings: true,
    });
    expect(normalizeMarketMoversFilterDraft({
      ...draft,
      minPrice: Number.NaN,
      minVolume: -10,
    })).toMatchObject({ minPrice: 0, minVolume: 0 });
  });

  it('makes filters available before any manual scan in Full View', () => {
    useMarketMoversStore.setState({ snapshot: null, status: 'idle' });
    const markup = renderToStaticMarkup(<MarketMoversFullView />);
    expect(markup).toContain('Market exchange');
    expect(markup).toContain('All Exchanges');
    expect(markup).not.toContain('NSE + BSE');
    expect(markup).toContain('>Filters</button>');
    expect(markup).toContain('Market Movers has not been scanned.');
    expect(markup).toContain('Scan Market');
  });

  it('retains exchange, volume surge, both price tables and filters with a cached snapshot', () => {
    const snapshot = {
      asOfDate: '2026-11-16',
      exchange: 'NSE',
      databaseRevision: 'fixture-1',
      gainers: [],
      losers: [],
      volumeSurge: [],
      targetSymbolCount: 0,
      fetchedSymbolCount: 0,
      failedSymbolCount: 0,
      qualifyingSymbolCount: 0,
      excludedSymbolCount: 0,
      coverageWarning: null,
      incompleteUniverseWarning: null,
      fetchFailureMessages: [],
    } as unknown as MarketMoversSnapshot;
    useMarketMoversStore.setState({ snapshot, status: 'ready' });
    const markup = renderToStaticMarkup(<MarketMoversFullView />);
    expect(markup).toContain('Market exchange');
    expect(markup).toContain('Volume surge');
    expect(markup).toContain('TOP GAINERS');
    expect(markup).toContain('TOP LOSERS');
    expect(markup).toContain('>Filters</button>');
  });

  it('formats dynamic exchange labels without injecting ghost NSE/BSE or absent exchanges in Full View', () => {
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

    useMarketMoversStore.setState({
      settings: { ...draft, exchange: 'NSE' },
      snapshot: null,
      status: 'idle',
    });
    const markup = renderToStaticMarkup(<MarketMoversFullView />);
    expect(markup).toContain('<option value="all" selected="">All Exchanges</option>');
    expect(markup).not.toContain('<option value="NSE"');
    expect(markup).not.toContain('<option value="BSE"');
    expect(markup).not.toContain('NSE + BSE');
  });
});
