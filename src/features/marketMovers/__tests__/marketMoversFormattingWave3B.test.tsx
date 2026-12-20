import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildChartPriceLegendSnapshot } from '@/components/ChartPriceLegendOverlay';
import type { ChartLayout } from '@/engine/ChartEngine';
import type { OHLCBar } from '@/engine/types';
import { DEFAULT_RENKO_SETTINGS } from '@/features/charts/chartTypeTransformService';
import { MarketMoverRow } from '@/features/marketMovers/MarketMoverRow';
import type { NormalizedMoverRecord } from '@/features/marketMovers/marketMoversTypes';
import {
  formatMarketDateForExchange,
  formatPriceForExchange,
} from '@/plugins/exchangeProfiles';

function makeMoverRecord(
  exchange: string,
  symbol: string,
  close: number,
  volume: number,
): NormalizedMoverRecord {
  return {
    symbol,
    exchange,
    tradingDate: '2026-11-24',
    close,
    previousClose: close,
    absoluteChange: 0,
    changePercent: 0,
    volume,
    averageVolume20: null,
    volumeRatio20: null,
    corporateActionStatus: 'none',
    corporateActionEvents: [],
    corporateActionAdjusted: false,
    corporateActionWarning: null,
    instrument: { symbol, exchange },
  };
}

function makeLegendSnapshot(exchange: string, symbol: string, volume: number) {
  const bar: OHLCBar = {
    date: '2026-11-24',
    timestamp: 1,
    open: 100,
    high: 105,
    low: 99,
    close: 104,
    prevClose: 100,
    volume,
  };
  return buildChartPriceLegendSnapshot({
    instrument: { symbol, exchange },
    instrumentName: symbol,
    timeframe: 'D',
    chartType: 'candles',
    renkoSettings: DEFAULT_RENKO_SETTINGS,
    bars: [bar],
    viewport: { startIndex: 0, endIndex: 1 },
    compareOverlays: [],
    overlays: [],
    layout: {
      axisWidth: 64,
      leftAxisWidth: 0,
      chartWidth: 960,
      contentHeight: 500,
      priceHeight: 360,
      volumeHeight: 80,
      paneHeight: 60,
      paneHeights: [],
      paneTops: [],
      priceAxisGap: 0,
    } as ChartLayout,
    hoverBarIndex: null,
    onSaveIndicator: vi.fn(),
    onRemoveIndicator: vi.fn(),
    onToggleIndicatorVisibility: vi.fn(),
    secondaryLegendExpanded: true,
  });
}

describe('Wave 3B exchange-aware formatting', () => {
  it('formats prices and market dates per exchange profile with neutral fallbacks', () => {
    expect(formatPriceForExchange(2500, 'NSE')).toBe('₹2500.00');
    expect(formatPriceForExchange(60500, 'CRYPTO')).toBe('$60500.00');
    expect(formatPriceForExchange(204.5, 'NASDAQ')).toBe('$204.50');
    expect(formatPriceForExchange(Number.NaN, 'CRYPTO')).toBe('—');

    const instant = new Date('2026-11-24T19:00:00Z');
    expect(formatMarketDateForExchange(instant, 'NSE')).toBe('2026-11-25');
    expect(formatMarketDateForExchange(instant, 'CRYPTO')).toBe('2026-11-24');
    expect(formatMarketDateForExchange(instant, 'NASDAQ')).toBe('2026-11-24');
    expect(formatMarketDateForExchange(instant)).toBe('2026-11-24');
  });

  it('renders MarketMoverRow currency and volume grouping according to exchange profile', () => {
    const noop = vi.fn();
    const cryptoMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeMoverRecord('CRYPTO', 'BTCUSD', 60500, 1_500_000)}
        index={0}
        selected={false}
        metric="volume"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(cryptoMarkup).toContain('$60500.00');
    expect(cryptoMarkup).not.toContain('₹');
    expect(cryptoMarkup).toContain('1,500,000');

    const nseMarkup = renderToStaticMarkup(
      <MarketMoverRow
        record={makeMoverRecord('NSE', 'INFY', 2500, 1_500_000)}
        index={0}
        selected={false}
        metric="volume"
        onSelect={noop}
        onOpenActive={noop}
        onOpenNewTab={noop}
      />,
    );
    expect(nseMarkup).toContain('₹2500.00');
    expect(nseMarkup).toContain('15,00,000');
  });

  it('formats ChartPriceLegendOverlay volume with metric/en-US fallback for non-India exchanges', () => {
    const cryptoSnapshot = makeLegendSnapshot('CRYPTO', 'BTCUSD', 1_500_000);
    expect(cryptoSnapshot.segments.at(-2)).toMatchObject({
      text: '1.50M',
      tooltip: 'Volume 1,500,000',
    });

    const nseSnapshot = makeLegendSnapshot('NSE', 'INFY', 1_500_000);
    expect(nseSnapshot.segments.at(-2)).toMatchObject({
      text: '15.00 L',
      tooltip: 'Volume 15,00,000',
    });
  });
});
