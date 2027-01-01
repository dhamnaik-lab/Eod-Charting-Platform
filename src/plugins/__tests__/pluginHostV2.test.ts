import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopApi, DesktopShellApi } from '@/platform/types';
import type { RenkoSettings } from '@/engine/types';

const { invokePluginCommandMock, onPluginEventMock, getDesktopApiMock, requireDesktopApiMock } =
  vi.hoisted(() => ({
    invokePluginCommandMock: vi.fn(),
    onPluginEventMock: vi.fn(),
    getDesktopApiMock: vi.fn(),
    requireDesktopApiMock: vi.fn(),
  }));

vi.mock('@/platform/pluginClient', () => ({
  invokePluginCommand: invokePluginCommandMock,
  onPluginEvent: onPluginEventMock,
}));

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: getDesktopApiMock,
  hasDesktopApi: () => Boolean(getDesktopApiMock()),
  requireDesktopApi: requireDesktopApiMock,
}));

import { PluginHost } from '@/plugins/pluginHost';
import { pluginHost } from '@/plugins/hostRuntime';
import {
  formatTimeForExchange,
  formatVolumeWithScheme,
  resolveExchangeProfile,
} from '@/plugins/exchangeProfiles';
import { formatVolume } from '@/engine/Crosshair';
import {
  getPluginScopedConfiguration,
  readExchangeChoices,
  scannerExchange,
  setPluginScopedConfiguration,
} from '@/features/app/appSettingsService';
import { registerMenuCommandRouter, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { listAllWatchlistProviders } from '@/plugins/india-bhavcopy/watchlists/officialWatchlistProviders';
import { useUiStore } from '@/store/uiStore';
import { buildChartPriceLegendSnapshot } from '@/components/ChartPriceLegendOverlay';
import type { RegisteredPlugin } from '@/plugins/types';

const DummyWindow = () => null;
const DummySettingsTab = () => null;

const SAMPLE_RENKO_SETTINGS: RenkoSettings = {
  boxSizeMode: 'traditional',
  boxSize: 1,
  percent: 1,
  atrPeriod: 14,
  priceSource: 'bar_close',
  anchorPolicy: 'first_close',
  showWicks: false,
  wickMode: 'source_range',
  includeIncompleteBrick: false,
};

function createPluginFixture(
  id: string,
  onload: NonNullable<RegisteredPlugin['instance']>['onload'],
): RegisteredPlugin {
  return {
    manifest: {
      id,
      name: `Plugin ${id}`,
      version: '1.0.0',
      type: 'ui-window',
      status: 'bundled',
      description: 'Phase 1-D test fixture',
      capabilities: ['ui:window'],
    },
    externalLoadingSupported: false,
    defaultEnabled: true,
    instance: { onload },
  };
}

describe('Phase 1-D PluginHost v2 extension points', () => {
  beforeEach(() => {
    invokePluginCommandMock.mockReset();
    onPluginEventMock.mockReset();
    getDesktopApiMock.mockReset();
    requireDesktopApiMock.mockReset();
  });

  afterEach(async () => {
    await pluginHost.unregister('p1d-global-test');
    vi.clearAllMocks();
  });

  it('registers all six v2 extension points and auto-disposes them on stopPlugin', async () => {
    const menuTriggered = vi.fn();
    const paletteAction = vi.fn();
    const backendUnlisten = vi.fn();
    onPluginEventMock.mockReturnValue(backendUnlisten);

    const host = new PluginHost([
      createPluginFixture('sample-market', (ctx) => {
        ctx.registerWindow({
          id: 'sample-feed-window',
          title: 'Sample Feed',
          component: DummyWindow,
        });
        ctx.registerMenuContribution({
          parentMenu: 'Tools',
          id: 'open_sample_feed',
          label: 'Sample Feed...',
          commandEvent: 'plugin:sample:open',
          onTrigger: menuTriggered,
        });
        ctx.registerSettingsTab({
          id: 'sample-settings',
          label: 'Sample Feed',
          description: 'Configure sample feed',
          component: DummySettingsTab,
        });
        ctx.registerCommandPaletteItems([
          {
            id: 'sample-cmd',
            name: 'Open Sample Feed',
            category: 'Plugins',
            action: paletteAction,
          },
        ]);
        ctx.registerExchangeProfile({
          exchange: 'NASDAQ',
          label: 'NASDAQ Stock Market',
          currencySymbol: '$',
          numberLocale: 'en-US',
          volumeUnitScheme: 'metric',
          timezone: 'America/New_York',
          timezoneLabel: 'ET',
        });
        ctx.registerWatchlistProvider({
          id: 'sample-nasdaq-100',
          label: 'NASDAQ 100',
          watchlistPrefix: 'NASDAQ',
          exchange: 'NASDAQ',
          groups: [
            {
              id: 'ndx',
              name: 'NASDAQ 100',
              exchange: 'NASDAQ',
              memberCount: 100,
            },
          ],
        });
        ctx.onBackendEvent('progress', () => {});
      }),
    ]);

    expect(await host.startPlugin('sample-market')).toBe(true);

    expect(host.listRegisteredWindows()).toHaveLength(1);
    expect(host.getRegisteredWindow('sample-feed-window')?.pluginId).toBe('sample-market');
    expect(host.listMenuContributions('Tools')).toHaveLength(1);
    expect(host.listSettingsTabs()).toHaveLength(1);
    expect(host.getSettingsTab('sample-settings')?.registration.label).toBe('Sample Feed');
    expect(host.listCommandPaletteItems()).toHaveLength(1);
    expect(host.getExchangeProfile('nasdaq')?.timezoneLabel).toBe('ET');
    expect(host.getWatchlistProvider('sample-nasdaq-100')?.exchange).toBe('NASDAQ');

    expect(host.dispatchMenuCommand('plugin:sample:open', { source: 'menu' })).toBe(true);
    expect(menuTriggered).toHaveBeenCalledWith({ source: 'menu' });
    expect(host.dispatchMenuCommand('menu:unknown')).toBe(false);

    host.listCommandPaletteItems()[0]?.action();
    expect(paletteAction).toHaveBeenCalledTimes(1);

    await host.stopPlugin('sample-market');

    expect(host.listRegisteredWindows()).toHaveLength(0);
    expect(host.listMenuContributions()).toHaveLength(0);
    expect(host.listSettingsTabs()).toHaveLength(0);
    expect(host.listCommandPaletteItems()).toHaveLength(0);
    expect(host.getExchangeProfile('NASDAQ')).toBeNull();
    expect(host.listWatchlistProviders()).toHaveLength(0);
    expect(backendUnlisten).toHaveBeenCalledTimes(1);
  });

  it('delegates invokeBackend and scoped app/database getConfig/setConfig cleanly', async () => {
    const dbSettings = new Map<string, string>();
    let savedAppPayload: Record<string, unknown> = {
      theme: 'dark',
      defaultExchange: 'NSE',
      candleUpColor: '#26a69a',
      candleDownColor: '#ef5350',
      gridColor: '#1e2a3a',
      crosshairColor: '#5588aa',
      chartColorsCustomized: false,
      pluginEnabled: {},
      pluginConfigurations: { existing: { keep: true } },
      eodAlertRules: [],
      eodAlertHistory: [],
      scannerWorkspace: {},
      profileDirectory: '/profile',
      defaultProfileDirectory: '/profile',
    };

    const fakeApi = {
      getSetting: vi.fn(async (key: string) => dbSettings.get(key) ?? null),
      setSetting: vi.fn(async ({ key, value }: { key: string; value: string }) => {
        dbSettings.set(key, value);
      }),
      getAppProfileSettings: vi.fn(async () => savedAppPayload),
      saveAppProfileSettings: vi.fn(async (next: Record<string, unknown>) => {
        savedAppPayload = { ...savedAppPayload, ...next };
      }),
    } as unknown as DesktopApi;

    getDesktopApiMock.mockReturnValue(fakeApi);
    requireDesktopApiMock.mockReturnValue(fakeApi);
    invokePluginCommandMock.mockResolvedValueOnce({ rows: 42 });

    const host = new PluginHost([createPluginFixture('feed-x', () => {})]);
    const ctx = host.createContext('feed-x');

    const res = await ctx.invokeBackend<{ rows: number }>('sync_now', { days: 5 }, { mutatesPrices: true });
    expect(res).toEqual({ rows: 42 });
    expect(invokePluginCommandMock).toHaveBeenCalledWith(
      'feed-x',
      'sync_now',
      { days: 5 },
      { mutatesPrices: true },
    );

    // Database scope isolates under plugin.<pluginId>.<key>
    expect(await ctx.getConfig('database', 'cursor', '2026-01-01')).toBe('2026-01-01');
    await ctx.setConfig('database', 'cursor', '2026-12-10');
    expect(dbSettings.get('plugin.feed-x.cursor')).toBe('"2026-12-10"');
    expect(await ctx.getConfig('database', 'cursor', 'fallback')).toBe('2026-12-10');

    // App scope isolates under pluginConfigurations[pluginId] without clobbering siblings
    expect(await ctx.getConfig('app', 'retries', 3)).toBe(3);
    await ctx.setConfig('app', 'retries', 7);
    expect(await ctx.getConfig('app', 'retries', 3)).toBe(7);
    expect((savedAppPayload.pluginConfigurations as Record<string, unknown>).existing).toEqual({
      keep: true,
    });
  });

  it('routes non-core menu events to active pluginHost menu contributions', async () => {
    const onPluginMenu = vi.fn();
    pluginHost.register(
      createPluginFixture('p1d-global-test', (ctx) => {
        ctx.registerMenuContribution({
          parentMenu: 'File',
          id: 'p1d_custom_menu',
          label: 'Custom Plugin Action',
          commandEvent: 'plugin:p1d:customAction',
          onTrigger: onPluginMenu,
        });
      }),
    );
    await pluginHost.startPlugin('p1d-global-test');

    let menuCallback: ((command: string, payload?: unknown) => void) | null = null;
    const shellApi: DesktopShellApi = {
      getAppInfo: vi.fn(),
      openExternal: vi.fn(),
      syncMenuState: vi.fn(),
      onMenuCommand: (cb) => {
        menuCallback = cb;
        return () => {};
      },
    };
    const chartHandle = {} as MenuRouterChartHandle;
    const afterDispatch = vi.fn();

    registerMenuCommandRouter(shellApi, () => chartHandle, afterDispatch);
    expect(menuCallback).not.toBeNull();
    menuCallback!('plugin:p1d:customAction', { tab: 'daily' });

    expect(onPluginMenu).toHaveBeenCalledWith({ tab: 'daily' });
    expect(afterDispatch).toHaveBeenCalledTimes(1);
  });

  it('falls back to generic exchange formatting on desktop without an active India profile', () => {
    getDesktopApiMock.mockReturnValue({});

    expect(resolveExchangeProfile('NSE_INDEX')).toMatchObject({
      numberLocale: 'en-US',
      volumeUnitScheme: 'metric',
      timezoneLabel: 'UTC',
      suppressPrevCloseFallback: false,
    });
  });

  it('resolves ExchangeProfiles with plugin override > built-in India > generic fallback and formats legend/volume cleanly', async () => {
    // Built-in India profiles preserve Indian volume units, IST, and NSE_INDEX/BSE# policies
    const nseProfile = resolveExchangeProfile('NSE');
    expect(nseProfile.volumeUnitScheme).toBe('indian');
    expect(nseProfile.timezoneLabel).toBe('IST');
    expect(nseProfile.defaultScannerSeriesFilter).toBe('nseEquity');
    expect(nseProfile.excludedSearchSymbolSuffixes).toEqual([]);
    expect(resolveExchangeProfile('BSE').excludedSearchSymbolSuffixes).toEqual(['#']);
    expect(resolveExchangeProfile('NSE_INDEX').suppressPrevCloseFallback).toBe(true);

    // Generic international market defaults to metric / USD / UTC
    const genericNasdaq = resolveExchangeProfile('NASDAQ');
    expect(genericNasdaq.volumeUnitScheme).toBe('metric');
    expect(genericNasdaq.numberLocale).toBe('en-US');
    expect(genericNasdaq.timezoneLabel).toBe('UTC');
    expect(genericNasdaq.excludedSearchSymbolSuffixes).toEqual([]);
    expect(genericNasdaq.defaultScannerSeriesFilter).toBe('all');
    const genericCrypto = resolveExchangeProfile('CRYPTO');
    expect(genericCrypto.excludedSearchSymbolSuffixes).toEqual([]);
    expect(genericCrypto.defaultScannerSeriesFilter).toBe('all');

    // Volume formatting for both schemes
    expect(formatVolume(12_500_000, 'indian')).toBe('1.25 Cr');
    expect(formatVolume(250_000, 'indian')).toBe('2.50 L');
    expect(formatVolume(12_500_000, 'metric')).toBe('12.50M');
    expect(formatVolume(2_500_000_000, 'metric')).toBe('2.50B');
    expect(formatVolumeWithScheme(150_000, 'metric')).toBe('150.0K');

    // Plugin-registered ExchangeProfile overrides generic fallback
    pluginHost.register(
      createPluginFixture('p1d-global-test', (ctx) => {
        ctx.registerExchangeProfile({
          exchange: 'NASDAQ',
          label: 'NASDAQ Live',
          currencySymbol: '$',
          numberLocale: 'en-US',
          volumeUnitScheme: 'metric',
          timezone: 'America/New_York',
          timezoneLabel: 'ET',
        });
        ctx.registerWatchlistProvider({
          id: 'p1d-us-tech',
          label: 'US Tech',
          watchlistPrefix: 'US',
          exchange: 'NASDAQ',
          groups: [],
        });
      }),
    );
    await pluginHost.startPlugin('p1d-global-test');

    expect(resolveExchangeProfile('NASDAQ').timezoneLabel).toBe('ET');
    expect(formatTimeForExchange(new Date('2026-12-10T15:00:00Z'), 'NASDAQ').timezoneLabel).toBe('ET');
    expect(listAllWatchlistProviders().some((provider) => provider.id === 'p1d-us-tech')).toBe(true);

    // ChartPriceLegendOverlay uses metric volume for NASDAQ and Indian volume + BSE# settlement note for BSE
    const nasdaqSnapshot = buildChartPriceLegendSnapshot({
      instrument: { symbol: 'AAPL', exchange: 'NASDAQ' },
      instrumentName: 'Apple Inc.',
      timeframe: 'D',
      chartType: 'candles',
      renkoSettings: SAMPLE_RENKO_SETTINGS,
      bars: [
        {
          date: '2026-12-10',
          timestamp: 1765324800000,
          open: 240,
          high: 245,
          low: 239,
          close: 244,
          prevClose: 240,
          volume: 12_500_000,
        },
      ],
      viewport: { startIndex: 0, endIndex: 1 },
      compareOverlays: [],
      overlays: [],
      hoverBarIndex: 0,
    });
    expect(nasdaqSnapshot.segments.some((segment) => segment.text === '12.50M')).toBe(true);

    const bseSettlementSnapshot = buildChartPriceLegendSnapshot({
      instrument: { symbol: 'TCS#', exchange: 'BSE' },
      instrumentName: 'TCS',
      timeframe: 'D',
      chartType: 'candles',
      renkoSettings: SAMPLE_RENKO_SETTINGS,
      bars: [
        {
          date: '2026-12-10',
          timestamp: 1765324800000,
          open: 4000,
          high: 4020,
          low: 3990,
          close: 4050,
          prevClose: 4000,
          volume: 250_000,
        },
      ],
      viewport: { startIndex: 0, endIndex: 1 },
      compareOverlays: [],
      overlays: [],
      hoverBarIndex: 0,
    });
    expect(bseSettlementSnapshot.segments.some((segment) => segment.text === 'Official close')).toBe(true);
    expect(bseSettlementSnapshot.segments.some((segment) => segment.text === '2.50 L')).toBe(true);
  });

  it('keeps lean exchange choices neutral and respects discovered venues and India defaults', async () => {
    expect(scannerExchange('NASDAQ', 'BSE', 'NSE')).toBe('NASDAQ');
    expect(scannerExchange('  ', 'BSE', 'NSE')).toBe('BSE');
    expect(scannerExchange('', '', 'NSE')).toBe('NSE');
    expect(scannerExchange('', '', '')).toBe('');
    const listExchanges = vi.fn().mockResolvedValue([]);
    const getRuntimeCapabilities = vi.fn().mockResolvedValue({ plugins: [] });
    getDesktopApiMock.mockReturnValue({ listExchanges, getRuntimeCapabilities });
    expect(await readExchangeChoices()).toEqual({ exchanges: [], defaultExchange: '' });
    listExchanges.mockResolvedValueOnce([' nasdaq ', 'NASDAQ', 'crypto']);
    expect(await readExchangeChoices()).toEqual({ exchanges: ['NASDAQ', 'CRYPTO'], defaultExchange: '' });
    getRuntimeCapabilities.mockResolvedValueOnce({ plugins: [{ id: 'india-ca' }], offeredExchanges: ['NSE', 'BSE'] });
    expect(await readExchangeChoices()).toEqual({ exchanges: ['NSE', 'BSE'], defaultExchange: 'NSE' });
    getRuntimeCapabilities.mockRejectedValueOnce(new Error('offline'));
    expect(await readExchangeChoices()).toEqual({ exchanges: [], defaultExchange: '' });
  });

  it('starts a window with the exchange of the settings, or with one that the database has', async () => {
    const listExchanges = vi.fn();
    const getAppProfileSettings = vi.fn().mockResolvedValue({ defaultExchange: '' });
    getDesktopApiMock.mockReturnValue({
      listExchanges,
      getAppProfileSettings,
      getRuntimeCapabilities: vi.fn().mockResolvedValue({ plugins: [], offeredExchanges: ['NSE', 'BSE'] }),
    });
    const first = async (held: string[]) => {
      listExchanges.mockResolvedValueOnce(held);
      return (await readExchangeChoices()).defaultExchange;
    };
    expect(await first(['BSE', 'NSE', 'NSE_INDEX'])).toBe('NSE');
    expect(await first(['BSE', 'BSE_INDEX'])).toBe('BSE');
    expect(await first(['NASDAQ'])).toBe('');
    getAppProfileSettings.mockResolvedValue({ defaultExchange: 'nasdaq' });
    expect(await first(['NASDAQ', 'NSE'])).toBe('NASDAQ');
    expect(await first([])).toBe('NASDAQ');
  });

  it('tracks generic plugin window state in uiStore and isolated config bags in appSettingsService', () => {
    const store = useUiStore.getState();
    expect(store.isPluginWindowOpen('p1d-tool')).toBe(false);

    store.openPluginWindow('p1d-tool', { section: 'sync' });
    expect(useUiStore.getState().isPluginWindowOpen('p1d-tool')).toBe(true);
    expect(useUiStore.getState().pluginWindows['p1d-tool']).toEqual({
      open: true,
      openRequestCount: 1,
      payload: { section: 'sync' },
    });

    store.openPluginWindow('p1d-tool');
    expect(useUiStore.getState().pluginWindows['p1d-tool']?.openRequestCount).toBe(2);

    store.closePluginWindow('p1d-tool');
    expect(useUiStore.getState().isPluginWindowOpen('p1d-tool')).toBe(false);

    const updated = setPluginScopedConfiguration({ other: { a: 1 } }, 'feed-x', { retries: 5 });
    expect(getPluginScopedConfiguration(updated, 'feed-x')).toEqual({ retries: 5 });
    expect(getPluginScopedConfiguration(updated, 'other')).toEqual({ a: 1 });
  });
});
