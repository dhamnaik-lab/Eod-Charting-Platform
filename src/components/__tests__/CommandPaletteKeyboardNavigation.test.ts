import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isSymbolExcludedFromSearch } from '../CommandPalette';
import { pluginHost } from '@/plugins/hostRuntime';

const source = readFileSync(resolve(process.cwd(), 'src/components/CommandPalette.tsx'), 'utf8');

afterEach(async () => {
  await pluginHost.unregister('cmd-palette-suffix-test');
});

describe('Command Palette keyboard navigation', () => {
  it('filters search and recent symbols via ExchangeProfile excludedSearchSymbolSuffixes', () => {
    const filter = source.indexOf('rawSymbols = rawSymbols.filter((symbol) => !isSymbolExcludedFromSearch(symbol));');
    expect(filter).toBeGreaterThan(source.indexOf('rawSymbols = recentSymbols'));
    expect(filter).toBeLessThan(source.indexOf('const symbolResults'));
    expect(source).not.toContain('DEFAULT_EXCHANGES');

    expect(isSymbolExcludedFromSearch({ exchange: 'BSE', symbol: 'TCS#' })).toBe(true);
    expect(isSymbolExcludedFromSearch({ exchange: 'BSE', symbol: 'TCS' })).toBe(false);
    expect(isSymbolExcludedFromSearch({ exchange: 'CRYPTO', symbol: 'BTC#' })).toBe(false);
    expect(isSymbolExcludedFromSearch({ exchange: 'NASDAQ', symbol: 'AAPL#' })).toBe(false);
  });

  it('respects plugin-registered excludedSearchSymbolSuffixes dynamically', async () => {
    pluginHost.register({
      manifest: {
        id: 'cmd-palette-suffix-test',
        name: 'Suffix Test Plugin',
        version: '1.0.0',
        type: 'ui-window',
        status: 'bundled',
        description: 'Test suffix filter',
        capabilities: [],
      },
      externalLoadingSupported: false,
      defaultEnabled: true,
      instance: {
        onload: (ctx) => {
          ctx.registerExchangeProfile({
            exchange: 'CRYPTO',
            label: 'Crypto',
            excludedSearchSymbolSuffixes: ['.PERP'],
          });
        },
      },
    });
    await pluginHost.startPlugin('cmd-palette-suffix-test');

    expect(isSymbolExcludedFromSearch({ exchange: 'CRYPTO', symbol: 'BTC.PERP' })).toBe(true);
    expect(isSymbolExcludedFromSearch({ exchange: 'CRYPTO', symbol: 'BTCUSD' })).toBe(false);
  });

  it('does not intercept Tab or Shift+Tab from symbol search', () => {
    const start = source.indexOf('const handleInputKeyDown');
    const end = source.indexOf('return (', start);
    const handler = source.slice(start, end);
    expect(handler).not.toContain("e.key === 'Tab'");
    expect(handler).not.toContain('setExchangeFilter');
  });

  it('preserves keyboard search, result navigation and close keys', () => {
    for (const key of ['Escape', 'ArrowUp', 'ArrowDown', 'Enter']) {
      expect(source).toContain(`e.key === '${key}'`);
    }
    expect(source).toContain('onKeyDown={handleInputKeyDown}');
    expect(source).toContain("aria-label={isSymbolMode ? 'Search symbols' : 'Search symbols and commands'}");
  });

  it('keeps dynamic exchange filter buttons without hardcoded NSE/BSE defaults or misleading Tab instructions', () => {
    expect(source).toContain("(['all', ...availableExchanges] as const).map");
    expect(source).toContain("'all'");
    expect(source).toContain("setAvailableExchanges(cleaned);");
    expect(source).not.toContain("['NSE', 'BSE']");
    expect(source).toContain('onClick={() => {');
    expect(source).toContain('Exchange: choose a filter button');
    expect(source).not.toContain('>Tab</kbd> Filter Exchange');
  });
});
