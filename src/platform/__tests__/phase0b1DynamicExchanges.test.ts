import { describe, expect, it, vi } from 'vitest';
import { getTauriDesktopApi } from '../tauriDesktop';
import {
  loadSymbolBrowserState,
  parseSymbolBrowserQuery,
} from '../../features/charts/chartSymbolSearchService';

describe('Phase 0B-1 dynamic exchanges and symbol search', () => {
  it('invokes list_exchanges via Tauri bridge', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const coreModule = await import('@tauri-apps/api/core');
    const invokeSpy = vi.spyOn(coreModule, 'invoke').mockResolvedValue(['NSE', 'BSE', 'NASDAQ', 'CRYPTO']);

    const api = getTauriDesktopApi();
    expect(api).not.toBeNull();
    const exchanges = await api!.listExchanges();
    expect(exchanges).toEqual(['NSE', 'BSE', 'NASDAQ', 'CRYPTO']);
    expect(invokeSpy).toHaveBeenCalledWith('list_exchanges', undefined);
    invokeSpy.mockRestore();
  });

  it('parses dynamic exchange prefixes and forwards seriesValues in symbol browser loads', async () => {
    const parsed = parseSymbolBrowserQuery('NASDAQ : AAPL', 'all');
    expect(parsed).toEqual({ query: 'AAPL', exchangeFilter: 'NASDAQ' });

    const listSymbols = vi.fn().mockResolvedValue([]);
    const searchSymbols = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('window', {});
    const apiModule = await import('../desktop');
    const getApiSpy = vi.spyOn(apiModule, 'getDesktopApi').mockReturnValue({
      listSymbols,
      searchSymbols,
    } as unknown as ReturnType<typeof apiModule.getDesktopApi>);

    const result = await loadSymbolBrowserState('E:/db/market.sqlite3', 'CRYPTO : BTCUSD', 'all', ['SPOT']);
    expect(result?.state.symbolBrowserLoadedDatabasePath).toBe('E:/db/market.sqlite3');
    expect(listSymbols).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'BTCUSD',
        exchange: 'CRYPTO',
        seriesValues: ['SPOT'],
      }),
    );
    getApiSpy.mockRestore();
  });
});
