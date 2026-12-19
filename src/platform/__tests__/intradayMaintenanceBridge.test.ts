import { afterEach, describe, expect, it, vi } from 'vitest';

// IEOD-01: the renderer side of the spike filter, the rebuild of bars and the
// delete of a symbol's intraday data.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const REBUILD = {
  version: 1, setting: 'off', symbols: 1, barFilesChecked: 1, barFilesRebuilt: 1, barsBuilt: 6, tradesLeftOut: 0,
  dailyFilesBuilt: 0, dailyFilesRemoved: 0, pending: null,
};

describe('IEOD-01 intraday maintenance bridge', () => {
  it('reads and saves the spike filter with only the fields of the contract', async () => {
    const stored = { version: 1, setting: '100bp', stored: false, defaultSetting: '100bp', maxBasisPoints: 10_000 };
    mock.invoke.mockResolvedValue(stored);
    const desktop = await api();
    await expect(desktop.getIntradaySpikeFilter({ version: 1, extra: true } as never)).resolves.toEqual(stored);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_spike_filter', { input: { version: 1 } });
    mock.invoke.mockResolvedValue(REBUILD);
    await expect(desktop.saveIntradaySpikeFilter({ version: 1, setting: 'off', extra: 1 } as never)).resolves.toEqual(REBUILD);
    expect(mock.invoke).toHaveBeenLastCalledWith('save_intraday_spike_filter', { input: { version: 1, setting: 'off' } });
  });

  it('starts a rebuild of the bars', async () => {
    mock.invoke.mockResolvedValue(REBUILD);
    await expect((await api()).rebuildIntradayBars({ version: 1 })).resolves.toEqual(REBUILD);
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('rebuild_intraday_bars', { input: { version: 1 } });
  });

  it('asks what one symbol has stored', async () => {
    mock.invoke.mockResolvedValue({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', tickDays: 1 });
    await (await api()).getIntradayStoredData({ version: 1, exchange: 'crypto', symbol: 'btcusd', extra: true } as never);
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('get_intraday_stored_data', {
      input: { version: 1, exchange: 'crypto', symbol: 'btcusd' },
    });
  });

  it('sends the symbol typed again with a delete, and nothing else', async () => {
    mock.invoke.mockResolvedValue({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', tickFilesRemoved: 1 });
    await (await api()).deleteIntradayData({
      version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', confirmSymbol: 'btcusd', extra: true,
    } as never);
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('delete_intraday_data', {
      input: { version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', confirmSymbol: 'btcusd' },
    });
  });

  it('passes a refusal of the backend on as it is', async () => {
    mock.invoke.mockRejectedValue('Type BTCUSD to delete its intraday data. Nothing was deleted.');
    await expect((await api()).deleteIntradayData({
      version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', confirmSymbol: '',
    })).rejects.toBe('Type BTCUSD to delete its intraday data. Nothing was deleted.');
  });
});
