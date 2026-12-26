// Daily charts after a save in Intraday Settings (Windows check 15). The real chart store on
// the real desktop bridge, with only the backend's answers faked: both keep daily bars, and
// no chart may be given bars from before the save.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntradaySettingsValues } from '@/platform';

const backend = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: backend.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: backend.listen }));
vi.mock('@/features/watchlists/watchlistService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/watchlists/watchlistService')>()),
  fetchWatchlists: vi.fn(async () => []),
}));

const DATABASE = 'E:\\db\\daily-source-test';
const FIRST = { symbol: 'ALPHA', exchange: 'NSE' };
const SECOND = { symbol: 'BETA', exchange: 'NSE' };
const SETTINGS: IntradaySettingsValues = {
  filtering: 'show24Hours', filterWeekends: false,
  daySessionStart: '09:15', daySessionEnd: '15:30', nightSessionStart: '00:00', nightSessionEnd: '00:00',
  dailyBarsUse: 'exchangeTime', firstDayOfWeek: 'monday', marketTimeZone: '+05:30',
  dailyChartsRead: 'dailyFileWhenPresent', barTimeShows: 'start',
};

const settle = async () => {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  }
};

/**
 * Waits until the chart shows the close, and then a little longer, to see that nothing older comes
 * after it. A fixed wait alone failed now and then while the whole suite ran: the store starts the
 * read by itself, and each desktop call loads its module first, which takes longer on a busy PC.
 */
async function expectShown(read: () => number | undefined, close: number): Promise<void> {
  await vi.waitFor(() => expect(read()).toBe(close), { timeout: 8_000, interval: 10 });
  await settle();
  expect(read()).toBe(close);
}

/** A close for each choice that decides daily bars, so that a kept answer cannot pass for a new one. */
function closeUnder(settings: IntradaySettingsValues): number {
  if (settings.dailyChartsRead !== 'alwaysIntraday') return 81_116;
  return 80_116
    + (settings.daySessionEnd === '15:30' ? 0 : 1)
    + (settings.marketTimeZone === '+05:30' ? 0 : 2)
    + (settings.dailyBarsUse === 'exchangeTime' ? 0 : 4);
}

async function openChart(settings: IntradaySettingsValues, adjusted: boolean) {
  const stored = { settings };
  const snapshot = { activeDatabasePath: DATABASE, knownDatabases: [], dbStats: null, watchlists: [], theme: 'dark' };
  const settingsResult = () => ({
    version: 1, exchange: null, source: 'database', settings: stored.settings,
    exchangesWithOwnSettings: [], pcUtcOffsetMinutes: 330,
  });
  backend.invoke.mockImplementation(async (command: string, payload?: { input?: Record<string, unknown> }) => {
    const input = payload?.input ?? {};
    switch (command) {
      case 'get_app_snapshot': return snapshot;
      case 'get_db_stats': return null;
      case 'list_symbols': return [];
      case 'get_intraday_settings': return settingsResult();
      case 'save_intraday_settings':
        stored.settings = input.settings as IntradaySettingsValues;
        // The built daily file is there already, so the save builds and removes none.
        return { version: 1, saved: settingsResult(), dailyFilesBuilt: 0, dailyFilesRemoved: 0, dailyFilesPending: null };
      case 'get_eod_data_binary': {
        const close = closeUnder(stored.settings);
        return {
          requestedSymbol: input.symbol, requestedExchange: input.exchange,
          adjusted: input.adjusted === true,
          includeDividendAdjustments: input.includeDividendAdjustments === true,
          includeRightsAdjustments: input.includeRightsAdjustments === true,
          instrument: { symbol: input.symbol, exchange: input.exchange, name: null, series: null, isin: null },
          bars: [{ date: '2026-12-22', open: close, high: close, low: close, close, volume: 1 }],
          events: [],
        };
      }
      default: throw new Error(`not faked: ${command}`);
    }
  });

  const { getDesktopApi } = await import('@/platform');
  const { useChartStore } = await import('@/store/chartStore');
  const { createBlankChartTab } = await import('@/features/charts/chartTabWorkspaceService');
  const { applySavedIntradaySettings } = await import('@/features/intraday/intradayViewSettings');
  const memory = new Map<string, string>();
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: { invoke: (command: string, payload?: unknown) => backend.invoke(command, payload) },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    },
  });
  const api = getDesktopApi()!;
  useChartStore.setState({ snapshot, chartTabs: [], symbolBrowserLoadedDatabasePath: null, adjustedMode: adjusted });
  await settle();
  useChartStore.setState({
    chartTabs: [{ ...createBlankChartTab(1), id: 'tab-1', timeframe: 'D' }],
    activeChartTabId: 'tab-1', workspaceLayoutMode: 'single', maximizedChartTabId: null,
  });
  const show = async (instrument: typeof FIRST) => {
    await useChartStore.getState().loadInstrument(instrument);
    await settle();
  };
  return {
    show,
    shown: () => useChartStore.getState().chartTabs[0]!.rawBars.at(-1)?.close,
    // What the Intraday Settings window does after its Save button.
    save: async (changes: Partial<IntradaySettingsValues>) => {
      await api.saveIntradaySettings({ version: 1, exchange: null, settings: { ...stored.settings, ...changes } });
      await applySavedIntradaySettings(api);
      await settle();
    },
  };
}

describe('daily charts after a save in Intraday Settings', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    vi.resetModules();
  });

  it.each([true, false])('reads the built bars at once, and the daily file again when set back (adjusted: %s)', async (adjusted) => {
    const chart = await openChart(SETTINGS, adjusted);
    await chart.show(SECOND);
    await expectShown(chart.shown, 81_116);
    await chart.show(FIRST);
    await expectShown(chart.shown, 81_116);
    await chart.save({ dailyChartsRead: 'alwaysIntraday' });
    await expectShown(chart.shown, 80_116);
    // A symbol looked at before the save is not shown from what was kept, either.
    await chart.show(SECOND);
    await expectShown(chart.shown, 80_116);
    await chart.save({ dailyChartsRead: 'dailyFileWhenPresent' });
    await expectShown(chart.shown, 81_116);
  }, 60_000);

  it.each<[string, Partial<IntradaySettingsValues>]>([
    ['the day session', { daySessionEnd: '16:00' }],
    ['the market time zone', { marketTimeZone: '+00:00' }],
    ['"Daily bars use"', { dailyBarsUse: 'sessionTimes' }],
  ])('reads daily bars again after a change of %s', async (_name, changes) => {
    const before: IntradaySettingsValues = { ...SETTINGS, dailyChartsRead: 'alwaysIntraday' };
    const chart = await openChart(before, true);
    await chart.show(FIRST);
    await expectShown(chart.shown, 80_116);
    await chart.save(changes);
    const changed = closeUnder({ ...before, ...changes });
    expect(changed).not.toBe(80_116);
    await expectShown(chart.shown, changed);
  }, 60_000);
});
