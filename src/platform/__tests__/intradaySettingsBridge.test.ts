import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntradaySettingsValues } from '../types';

// IEOD-01 I6: the renderer side of `get_intraday_settings` and `save_intraday_settings`.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const VALUES: IntradaySettingsValues = {
  filtering: 'daySessionOnly', filterWeekends: true,
  daySessionStart: '09:00', daySessionEnd: '17:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'sunday', marketTimeZone: '-05:00',
  dailyChartsRead: 'alwaysIntraday', barTimeShows: 'end',
};

describe('IEOD-01 I6 intraday settings bridge', () => {
  it("reads the database's settings with a null exchange, and one exchange name's by name", async () => {
    const answer = {
      version: 1, exchange: null, source: 'database', settings: VALUES, exchangesWithOwnSettings: ['XCH'],
      pcUtcOffsetMinutes: 330,
    };
    mock.invoke.mockResolvedValue(answer);
    const desktop = await api();
    await expect(desktop.getIntradaySettings({ version: 1 })).resolves.toEqual(answer);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_settings', { input: { version: 1, exchange: null } });
    await desktop.getIntradaySettings({ version: 1, exchange: 'XCH', extra: true } as never);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_settings', { input: { version: 1, exchange: 'XCH' } });
  });

  it('saves only the fields of the contract', async () => {
    const saved = {
      version: 1,
      saved: {
        version: 1, exchange: 'XCH', source: 'exchange', settings: VALUES, exchangesWithOwnSettings: ['XCH'],
        pcUtcOffsetMinutes: 330,
      },
      dailyFilesBuilt: 2, dailyFilesRemoved: 0, dailyFilesPending: null,
    };
    mock.invoke.mockResolvedValue(saved);
    const desktop = await api();
    await expect(desktop.saveIntradaySettings({
      version: 1, exchange: 'XCH', settings: { ...VALUES, extra: 'no' } as IntradaySettingsValues,
    })).resolves.toEqual(saved);
    // The backend refuses a field it does not know.
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('save_intraday_settings', {
      input: { version: 1, exchange: 'XCH', settings: VALUES },
    });
  });

  it("removes an exchange name's own copy by sending no settings", async () => {
    mock.invoke.mockResolvedValue({ version: 1, saved: null, dailyFilesBuilt: 0, dailyFilesRemoved: 0, dailyFilesPending: null });
    await (await api()).saveIntradaySettings({ version: 1, exchange: 'XCH' });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('save_intraday_settings', {
      input: { version: 1, exchange: 'XCH', settings: null },
    });
  });

  it('passes a refusal of the backend on as it is', async () => {
    mock.invoke.mockRejectedValue('The night session and the day session overlap.');
    await expect((await api()).saveIntradaySettings({ version: 1, settings: VALUES }))
      .rejects.toBe('The night session and the day session overlap.');
  });

  it('does not treat a settings save as a change to end-of-day prices', async () => {
    const source = await import('node:fs').then(({ readFileSync }) =>
      readFileSync(new URL('../tauriDesktop.ts', import.meta.url), 'utf8'));
    const mutating = /const MUTATING_EOD_COMMANDS = new Set\(\[(.*?)\]\)/s.exec(source)?.[1] ?? '';
    expect(mutating).not.toContain('intraday');
  });
});
