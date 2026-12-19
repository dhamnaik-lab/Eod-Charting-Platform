import { afterEach, describe, expect, it, vi } from 'vitest';

// IEOD-01 I8: the renderer side of `get_intraday_price_step` and `save_intraday_price_step`.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const ANSWER = {
  version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: null, suggestedPriceStep: '0.5', hasTicks: true,
};

describe('IEOD-01 I8 price step bridge', () => {
  it('reads one symbol with only the fields of the contract', async () => {
    mock.invoke.mockResolvedValue(ANSWER);
    const desktop = await api();
    await expect(
      desktop.getIntradayPriceStep({ version: 1, exchange: 'crypto', symbol: 'btcusd', extra: true } as never),
    ).resolves.toEqual(ANSWER);
    // The backend refuses a field it does not know. Names go as typed: the backend stores them in capitals.
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('get_intraday_price_step', {
      input: { version: 1, exchange: 'crypto', symbol: 'btcusd' },
    });
  });

  it('saves the step as text, so it stays exact', async () => {
    mock.invoke.mockResolvedValue({ ...ANSWER, priceStep: '0.5' });
    const desktop = await api();
    await expect(
      desktop.saveIntradayPriceStep({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: '0.5' }),
    ).resolves.toMatchObject({ priceStep: '0.5' });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('save_intraday_price_step', {
      input: { version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: '0.5' },
    });
  });

  it('removes the step by sending none', async () => {
    mock.invoke.mockResolvedValue(ANSWER);
    await (await api()).saveIntradayPriceStep({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD' });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('save_intraday_price_step', {
      input: { version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: null },
    });
  });

  it('passes a refusal of the backend on as it is', async () => {
    mock.invoke.mockRejectedValue('The price step "0" must be above zero.');
    await expect(
      (await api()).saveIntradayPriceStep({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: '0' }),
    ).rejects.toBe('The price step "0" must be above zero.');
  });
});
