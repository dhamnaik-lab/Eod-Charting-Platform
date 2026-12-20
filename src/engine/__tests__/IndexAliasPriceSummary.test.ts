import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartEngine } from '../ChartEngine';
import { DARK_THEME, type OHLCBar } from '../types';
import * as exchangeProfiles from '@/plugins/exchangeProfiles';
import { pluginHost } from '@/plugins/hostRuntime';

interface SummaryHarness {
  buildPriceSummaryTokens(index: number): { text: string }[];
  buildTradingViewPriceSummary(index: number): { tokens: { text: string }[] };
  setSymbol(symbol: { symbol: string; exchange: string } | null): void;
  markDirty(): void;
}

function summaries(exchange: string, prevClose?: number): string[] {
  const bar: OHLCBar = {
    date: '2015-11-09', timestamp: Date.UTC(2015, 10, 9),
    open: 7788.25, high: 7937.75, low: 7771.7, close: 7915.2, volume: 100, prevClose,
  };
  const engine = Object.assign(Object.create(ChartEngine.prototype), {
    symbol: `${exchange}:NIFTY`, timeframe: 'D', bars: [bar], theme: DARK_THEME,
  }) as SummaryHarness;
  return [engine.buildPriceSummaryTokens(0), engine.buildTradingViewPriceSummary(0).tokens]
    .map((tokens) => tokens.map((token) => token.text).join(' '));
}

afterEach(async () => {
  await pluginHost.unregister('chart-engine-profile-test');
  vi.restoreAllMocks();
});

describe('index alias price summary', () => {
  it.each([undefined, 0, Number.NaN])('marks an unavailable index reference (%s) in both chart styles', (reference) => {
    for (const summary of summaries('NSE_INDEX', reference)) {
      expect(summary).toContain('Change unavailable');
      expect(summary).not.toContain('%');
    }
  });

  it('shows the correct change when alias history supplies the previous close', () => {
    for (const summary of summaries('NSE_INDEX', 7954.3)) {
      expect(summary).toContain('-39.10 (-0.49%)');
      expect(summary).not.toContain('Change unavailable');
    }
  });

  it('preserves the existing equity fallback', () => {
    for (const summary of summaries('NSE')) {
      expect(summary).toContain('%');
      expect(summary).not.toContain('Change unavailable');
    }
  });

  it('caches suppressPrevCloseFallback on setSymbol without resolving ExchangeProfile per frame', async () => {
    pluginHost.register({
      manifest: {
        id: 'chart-engine-profile-test',
        name: 'Chart Engine Profile Test',
        version: '1.0.0',
        type: 'ui-window',
        status: 'bundled',
        description: 'Test cached suppressPrevCloseFallback',
        capabilities: [],
      },
      externalLoadingSupported: false,
      defaultEnabled: true,
      instance: {
        onload: (ctx) => {
          ctx.registerExchangeProfile({
            exchange: 'SPX_INDEX',
            label: 'S&P 500 Index',
            suppressPrevCloseFallback: true,
          });
        },
      },
    });
    await pluginHost.startPlugin('chart-engine-profile-test');

    const spy = vi.spyOn(exchangeProfiles, 'resolveExchangeProfile');
    const bar: OHLCBar = {
      date: '2026-12-10',
      timestamp: Date.UTC(2026, 11, 10),
      open: 100,
      high: 110,
      low: 95,
      close: 105,
      volume: 100,
    };
    const engine = Object.assign(Object.create(ChartEngine.prototype), {
      symbol: '',
      timeframe: 'D',
      bars: [bar],
      theme: DARK_THEME,
      markDirty: vi.fn(),
    }) as SummaryHarness;

    engine.setSymbol({ exchange: 'SPX_INDEX', symbol: 'SPX' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(engine.buildPriceSummaryTokens(0).map((t) => t.text).join(' ')).toContain('Change unavailable');
    expect(engine.buildTradingViewPriceSummary(0).tokens.map((t) => t.text).join(' ')).toContain('Change unavailable');
    // Repeated reads must reuse the cached flag rather than calling resolveExchangeProfile per frame.
    expect(spy).toHaveBeenCalledTimes(1);

    engine.setSymbol({ exchange: 'CRYPTO', symbol: 'BTCUSD' });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(engine.buildPriceSummaryTokens(0).map((t) => t.text).join(' ')).toContain('+5.00 (+5.00%)');
    expect(engine.buildTradingViewPriceSummary(0).tokens.map((t) => t.text).join(' ')).toContain('+5.00 (+5.00%)');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
