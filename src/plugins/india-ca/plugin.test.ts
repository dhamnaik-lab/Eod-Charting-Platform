import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginHost } from '@/plugins/pluginHost';
import { useChartStore } from '@/store/chartStore';
import { useUiStore } from '@/store/uiStore';
import { indiaCaPlugin } from './plugin';

const getRuntimeCapabilities = vi.hoisted(() => vi.fn());

vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  getDesktopApi: () => ({ getRuntimeCapabilities }),
}));

afterEach(() => {
  useUiStore.setState(useUiStore.getInitialState());
  vi.resetAllMocks();
});

describe('India Corporate Actions frontend lifecycle', () => {
  it.each([
    { plugins: [], degradedPlugins: [] },
    { plugins: [{ id: 'india-ca' }], degradedPlugins: ['india-ca'] },
  ])('omits all contributions when the India CA backend is unavailable', async (capabilities) => {
    getRuntimeCapabilities.mockResolvedValue(capabilities);
    const host = new PluginHost([indiaCaPlugin]);

    expect(await host.startPlugin('india-ca')).toBe(false);
    expect(host.isPluginActive('india-ca')).toBe(false);

    expect(host.listRegisteredWindows()).toEqual([]);
    expect(host.listCommandPaletteItems()).toEqual([]);
    expect(host.listExchangeProfiles()).toEqual([]);
    expect(host.dispatchMenuCommand('menu:openCorporateAction')).toBe(false);
  });

  it('registers one window and disposes menu, palette, and exchange profiles on stop', async () => {
    getRuntimeCapabilities.mockResolvedValue({ plugins: [{ id: 'india-ca' }], degradedPlugins: [] });
    const host = new PluginHost([indiaCaPlugin]);
    const initialTabs = useChartStore.getState().chartTabs;
    const initialTabId = useChartStore.getState().activeChartTabId;

    expect(await host.startPlugin('india-ca')).toBe(true);
    expect(host.listRegisteredWindows().map((entry) => entry.registration.id)).toEqual(['corporate-actions']);
    expect(host.getExchangeProfile('NSE')?.defaultSeriesFilters).toEqual(['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ']);
    expect(host.getExchangeProfile('NSE_INDEX')?.suppressPrevCloseFallback).toBe(true);
    expect(host.getExchangeProfile('BSE')).toMatchObject({ currencySymbol: '₹', timezoneLabel: 'IST' });
    expect(host.getExchangeProfile('BSE')?.settlementCloseNote).toBeTypeOf('function');

    expect(host.dispatchMenuCommand('menu:openCorporateAction')).toBe(true);
    const [paletteItem] = host.listCommandPaletteItems();
    expect(paletteItem.id).toBe('corporate-actions');
    paletteItem.action();
    expect(useUiStore.getState().pluginWindows['corporate-actions']).toMatchObject({
      open: true, openRequestCount: 2,
    });

    await host.stopPlugin('india-ca');

    expect(host.listRegisteredWindows()).toEqual([]);
    expect(host.listCommandPaletteItems()).toEqual([]);
    expect(host.listExchangeProfiles()).toEqual([]);
    expect(host.dispatchMenuCommand('menu:openCorporateAction')).toBe(false);
    expect(useUiStore.getState().pluginWindows['corporate-actions'].open).toBe(false);
    expect(useChartStore.getState().chartTabs).toBe(initialTabs);
    expect(useChartStore.getState().activeChartTabId).toBe(initialTabId);
  });
});
