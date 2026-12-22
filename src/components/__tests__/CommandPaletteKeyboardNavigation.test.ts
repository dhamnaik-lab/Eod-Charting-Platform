import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyCommandPaletteTextEdit,
  didPointerMove,
  isSymbolExcludedFromSearch,
  sanitizeSearchPasteText,
} from '../CommandPalette';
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

  it('keeps result rows at full height so long lists scroll instead of overlapping', () => {
    const start = source.indexOf('const itemStyle: React.CSSProperties = {');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(source.slice(start, source.indexOf('};', start))).toContain('flexShrink: 0');
  });

  it('lets the mouse select a row only when it moves, not when the list scrolls under it', () => {
    expect(didPointerMove(null, { x: 10, y: 20 })).toBe(false);
    expect(didPointerMove({ x: 10, y: 20 }, { x: 10, y: 20 })).toBe(false);
    expect(didPointerMove({ x: 10, y: 20 }, { x: 10, y: 21 })).toBe(true);
    expect(didPointerMove({ x: 10, y: 20 }, { x: 11, y: 20 })).toBe(true);
    expect(source).not.toContain('onMouseEnter={() => setSelectedIndex(i)}');
    expect(source).toContain('if (moved) setSelectedIndex(i);');
    expect(source).toContain('lastPointerRef.current = null;');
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

  it('uses a non-TSF role="textbox" search box instead of a native input', () => {
    expect(source).toContain('role="textbox"');
    expect(source).not.toContain('<input');
    expect(source).not.toContain('contentEditable');
    expect(source).toContain('aria-multiline={false}');
    expect(source).toContain('aria-autocomplete="list"');
  });

  it('supports typing, caret navigation, word deletion, select-all, and paste sanitization', () => {
    const mod = (key: string, extra?: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }>) => ({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...extra,
    });

    // Insert at end and mid-string
    const typed = applyCommandPaletteTextEdit({ query: 'TS', caretIndex: 1, selectionAll: false }, mod('C'));
    expect(typed).toEqual({ handled: true, query: 'TCS', caretIndex: 2, selectionAll: false });

    // ArrowLeft / ArrowRight / Home / End
    expect(applyCommandPaletteTextEdit(typed, mod('ArrowLeft'))).toEqual({
      handled: true,
      query: 'TCS',
      caretIndex: 1,
      selectionAll: false,
    });
    expect(applyCommandPaletteTextEdit(typed, mod('ArrowRight'))).toEqual({
      handled: true,
      query: 'TCS',
      caretIndex: 3,
      selectionAll: false,
    });
    expect(applyCommandPaletteTextEdit(typed, mod('Home'))).toEqual({
      handled: true,
      query: 'TCS',
      caretIndex: 0,
      selectionAll: false,
    });
    expect(applyCommandPaletteTextEdit({ query: 'TCS', caretIndex: 0, selectionAll: false }, mod('End'))).toEqual({
      handled: true,
      query: 'TCS',
      caretIndex: 3,
      selectionAll: false,
    });

    // Backspace & Ctrl+Backspace
    expect(applyCommandPaletteTextEdit({ query: 'TCS', caretIndex: 3, selectionAll: false }, mod('Backspace'))).toEqual({
      handled: true,
      query: 'TC',
      caretIndex: 2,
      selectionAll: false,
    });
    expect(
      applyCommandPaletteTextEdit({ query: 'BANK NIFTY', caretIndex: 10, selectionAll: false }, mod('Backspace', { ctrlKey: true })),
    ).toEqual({ handled: true, query: 'BANK ', caretIndex: 5, selectionAll: false });

    // Delete & Ctrl+Delete
    expect(applyCommandPaletteTextEdit({ query: 'TCS', caretIndex: 0, selectionAll: false }, mod('Delete'))).toEqual({
      handled: true,
      query: 'CS',
      caretIndex: 0,
      selectionAll: false,
    });
    expect(
      applyCommandPaletteTextEdit({ query: 'BANK NIFTY', caretIndex: 0, selectionAll: false }, mod('Delete', { ctrlKey: true })),
    ).toEqual({ handled: true, query: ' NIFTY', caretIndex: 0, selectionAll: false });

    // Select all + replace + clear
    const selected = applyCommandPaletteTextEdit({ query: 'TCS', caretIndex: 1, selectionAll: false }, mod('a', { ctrlKey: true }));
    expect(selected).toEqual({ handled: true, query: 'TCS', caretIndex: 3, selectionAll: true });
    expect(applyCommandPaletteTextEdit(selected, mod('I'))).toEqual({
      handled: true,
      query: 'I',
      caretIndex: 1,
      selectionAll: false,
    });
    expect(applyCommandPaletteTextEdit(selected, mod('Backspace'))).toEqual({
      handled: true,
      query: '',
      caretIndex: 0,
      selectionAll: false,
    });

    // Ctrl+V / C / X left unhandled for clipboard events
    expect(applyCommandPaletteTextEdit(selected, mod('v', { ctrlKey: true })).handled).toBe(false);

    // Paste sanitization strips newlines and collapses repeated whitespace
    expect(sanitizeSearchPasteText('  RELIANCE\r\n\t EQ  ')).toBe('RELIANCE EQ');
  });
});
