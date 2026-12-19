import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopApi, EodDataInput, IntradaySettingsValues } from '../types';

// The bridge keeps the answers of `getEodData`. A symbol with no daily file of
// its own has its daily bars built from intraday data, so the intraday
// commands that write, rebuild or remove those bars have to drop the kept
// answers, as a daily import does. Reads and the price step do not.

const mock = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mock.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const DAILY: EodDataInput = { symbol: 'BTCUSD', exchange: 'CRYPTO', adjusted: false, databasePath: 'E:\\db\\test' };
const SETTINGS: IntradaySettingsValues = {
  filtering: 'daySessionOnly', filterWeekends: true,
  daySessionStart: '09:00', daySessionEnd: '17:00', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'sunday', marketTimeZone: '-05:00',
  dailyChartsRead: 'alwaysIntraday', barTimeShows: 'end',
};

/** The backend: the daily bars are the dates stored now; every other command answers with an empty object. */
function backend() {
  const state = { dates: ['2026-10-01'], dailyReads: 0 };
  mock.invoke.mockImplementation(async (command: string) => {
    if (command !== 'get_eod_data_binary') return {};
    state.dailyReads += 1;
    return {
      requestedSymbol: 'BTCUSD', requestedExchange: 'CRYPTO', adjusted: false,
      includeDividendAdjustments: false, includeRightsAdjustments: false, instrument: null,
      bars: state.dates.map((date) => ({ date, open: 1, high: 1, low: 1, close: 1, volume: 1 })),
      events: [],
    };
  });
  return state;
}

const lastDate = async (desktop: DesktopApi) => (await desktop.getEodData(DAILY)).bars.at(-1)?.date;

describe('daily bars kept by the bridge and the intraday commands', () => {
  it('keeps a daily answer until something changes the prices', async () => {
    const state = backend();
    const desktop = await api();
    expect(await lastDate(desktop)).toBe('2026-10-01');
    state.dates.push('2026-10-26');
    expect(await lastDate(desktop)).toBe('2026-10-01');
    expect(state.dailyReads).toBe(1);
  });

  const changing: Array<[string, (desktop: DesktopApi) => Promise<unknown>]> = [
    ['import_intraday_csv', (desktop) => desktop.importIntradayCsv({
      version: 1, kind: 'ticks', filePath: 'ticks.csv', exchange: 'CRYPTO', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
    })],
    ['save_intraday_settings', (desktop) => desktop.saveIntradaySettings({ version: 1, settings: SETTINGS })],
    ['save_intraday_spike_filter', (desktop) => desktop.saveIntradaySpikeFilter({ version: 1, setting: 'off' })],
    ['rebuild_intraday_bars', (desktop) => desktop.rebuildIntradayBars({ version: 1 })],
    ['delete_intraday_data', (desktop) => desktop.deleteIntradayData({
      version: 1, exchange: 'CRYPTO', symbol: 'ETHUSD', confirmSymbol: 'ETHUSD',
    })],
  ];

  it.each(changing)('reads the daily bars from the backend again after %s', async (command, run) => {
    const state = backend();
    const desktop = await api();
    expect(await lastDate(desktop)).toBe('2026-10-01');
    state.dates.push('2026-10-26');
    await run(desktop);
    expect(mock.invoke.mock.calls.map(([name]) => name)).toContain(command);
    expect(await lastDate(desktop)).toBe('2026-10-26');
    expect(state.dailyReads).toBe(2);
  });

  const reading: Array<[string, (desktop: DesktopApi) => Promise<unknown>]> = [
    ['preview_intraday_csv', (desktop) => desktop.previewIntradayCsv({
      version: 1, kind: 'ticks', filePath: 'ticks.csv', fileUtcOffsetMinutes: 0, sizeDecimals: 0,
    })],
    ['cancel_intraday_csv_import', (desktop) => desktop.cancelIntradayCsvImport()],
    ['get_intraday_coverage', (desktop) => desktop.getIntradayCoverage({ version: 1, symbol: 'BTCUSD', exchange: 'CRYPTO' })],
    ['get_intraday_settings', (desktop) => desktop.getIntradaySettings({ version: 1 })],
    ['get_intraday_spike_filter', (desktop) => desktop.getIntradaySpikeFilter({ version: 1 })],
    ['get_intraday_stored_data', (desktop) => desktop.getIntradayStoredData({ version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD' })],
    ['save_intraday_price_step', (desktop) => desktop.saveIntradayPriceStep({
      version: 1, exchange: 'CRYPTO', symbol: 'BTCUSD', priceStep: '0.5',
    })],
  ];

  it.each(reading)('keeps the daily answer after %s, which changes no daily bar', async (command, run) => {
    const state = backend();
    const desktop = await api();
    expect(await lastDate(desktop)).toBe('2026-10-01');
    state.dates.push('2026-10-26');
    await run(desktop);
    expect(mock.invoke.mock.calls.map(([name]) => name)).toContain(command);
    expect(await lastDate(desktop)).toBe('2026-10-01');
    expect(state.dailyReads).toBe(1);
  });
});
