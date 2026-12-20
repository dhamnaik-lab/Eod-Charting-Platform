import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TileHeader } from '../TileHeader';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { pluginHost } from '@/plugins/hostRuntime';

vi.mock('@/store/chartStore', () => ({ useChartStore: (selector: (state: object) => unknown) => selector({ activateChartTab: () => {} }) }));

afterEach(async () => {
  await pluginHost.unregister('tile-header-profile-test');
});

describe('tiled index header gap guard', () => {
  it('matches the main header when previous close is unavailable', () => {
    const tab = { ...createBlankChartTab(1), instrument: { symbol: 'NIFTY', exchange: 'NSE_INDEX' },
      displayBars: [{ date: '2012-02-21', timestamp: Date.UTC(2012, 1, 21), open: 5561.9,
        high: 5621.5, low: 5561.75, close: 5607.15, volume: 100 }] };
    expect(renderToStaticMarkup(<TileHeader tab={tab} />)).toContain('Change unavailable');
    const equity = renderToStaticMarkup(<TileHeader tab={{ ...tab, instrument: { symbol: 'TEST', exchange: 'NSE' } }} />);
    expect(equity).toContain('+45.25 (+0.81%)');
  });

  it('respects suppressPrevCloseFallback from plugin-registered ExchangeProfiles and preserves generic fallback', async () => {
    pluginHost.register({
      manifest: {
        id: 'tile-header-profile-test',
        name: 'Index Profile Test',
        version: '1.0.0',
        type: 'ui-window',
        status: 'bundled',
        description: 'Test suppressPrevCloseFallback',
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
    await pluginHost.startPlugin('tile-header-profile-test');

    const baseBar = {
      date: '2026-12-10',
      timestamp: Date.UTC(2026, 11, 10),
      open: 100,
      high: 110,
      low: 95,
      close: 105,
      volume: 500,
    };
    const customIndex = renderToStaticMarkup(
      <TileHeader tab={{ ...createBlankChartTab(1), instrument: { symbol: 'SPX', exchange: 'SPX_INDEX' }, displayBars: [baseBar] }} />,
    );
    expect(customIndex).toContain('Change unavailable');

    const crypto = renderToStaticMarkup(
      <TileHeader tab={{ ...createBlankChartTab(1), instrument: { symbol: 'BTCUSD', exchange: 'CRYPTO' }, displayBars: [baseBar] }} />,
    );
    expect(crypto).toContain('+5.00 (+5.00%)');
    expect(crypto).not.toContain('Change unavailable');
  });
});
