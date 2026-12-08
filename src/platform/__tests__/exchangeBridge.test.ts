import { afterEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.resetModules();
});

describe('Dynamic exchange bridge', () => {
  it('lists active-database exchanges and forwards optional series values', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    mock.invoke.mockImplementation(async (command: string) => {
      if (command === 'list_exchanges') {
        return ['BSE', 'NASDAQ', 'CRYPTO'];
      }
      return [];
    });

    const { getTauriDesktopApi } = await import('../tauriDesktop');
    const api = getTauriDesktopApi();
    expect(api).not.toBeNull();

    await expect(api!.listExchanges()).resolves.toEqual(['BSE', 'NASDAQ', 'CRYPTO']);
    expect(mock.invoke).toHaveBeenNthCalledWith(1, 'list_exchanges', undefined);

    await api!.searchSymbols({ query: 'AA', seriesValues: ['EQ', 'BE'] });
    expect(mock.invoke).toHaveBeenLastCalledWith('search_symbols', {
      input: { query: 'AA', seriesValues: ['EQ', 'BE'] },
    });

    await api!.listSymbols({ exchange: 'NASDAQ', seriesValues: ['COMMON'] });
    expect(mock.invoke).toHaveBeenLastCalledWith('list_symbols', {
      input: { exchange: 'NASDAQ', seriesValues: ['COMMON'] },
    });
  });

  it('falls back to NSE/BSE when discovery is empty, unavailable or rejected', async () => {
    const { DEFAULT_EXCHANGE_IDS, loadAvailableExchanges } = await import('../exchanges');

    expect(DEFAULT_EXCHANGE_IDS).toEqual(['NSE', 'BSE']);
    expect(await loadAvailableExchanges(null)).toEqual(['NSE', 'BSE']);
    expect(await loadAvailableExchanges(undefined)).toEqual(['NSE', 'BSE']);
    expect(await loadAvailableExchanges({ listExchanges: async () => [] })).toEqual(['NSE', 'BSE']);
    expect(
      await loadAvailableExchanges({
        listExchanges: async () => {
          throw new Error('discovery unavailable');
        },
      }),
    ).toEqual(['NSE', 'BSE']);
  });

  it('keeps discovered multi-market exchanges selectable and normalizes identifiers', async () => {
    const {
      buildSymbolExchangeFilterOptions,
      loadAvailableExchanges,
      mergeExchangeOptions,
    } = await import('../exchanges');

    await expect(
      loadAvailableExchanges({
        listExchanges: async () => ['NASDAQ', 'crypto-spot', 'NASDAQ', 'NSE_INDEX'],
      }),
    ).resolves.toEqual(['NSE', 'BSE', 'NASDAQ', 'CRYPTO_SPOT', 'NSE_INDEX']);

    expect(
      buildSymbolExchangeFilterOptions(['NASDAQ', 'CRYPTO', 'NSE_INDEX', 'BSE_INDEX']),
    ).toEqual(['NSE', 'BSE', 'NASDAQ', 'CRYPTO', 'all']);

    expect(mergeExchangeOptions(['bad exchange', 'ALL', 'TOOLONGEXCHANGENAME'])).toEqual([
      'NSE',
      'BSE',
    ]);
  });
});
