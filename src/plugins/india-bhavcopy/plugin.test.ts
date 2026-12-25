import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadWatchlistImportService } from '@/features/watchlists/watchlistImportService';
import { PluginHost } from '@/plugins/pluginHost';
import { useUiStore } from '@/store/uiStore';
import { indiaBhavcopyPlugin } from './plugin';

const desktop = vi.hoisted(() => ({
  getRuntimeCapabilities: vi.fn(),
  onDownloadProgress: vi.fn(),
  onDownloadResult: vi.fn(),
}));

vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  getDesktopApi: () => desktop,
}));

// The plugin loads these when it starts. The first load takes seconds on a busy PC and
// is not what the tests below measure, so it does not count against their time limit.
beforeAll(async () => {
  await Promise.all([
    import('./bhavcopyStore'),
    import('./watchlists/officialWatchlistProviders'),
    import('./watchlists/officialWatchlistImportService'),
    import('@/store/chartStore'),
  ]);
}, 60_000);

afterEach(() => {
  useUiStore.setState(useUiStore.getInitialState());
  vi.resetAllMocks();
});

describe('India Bhavcopy frontend lifecycle', () => {
  it.each([
    { plugins: [], degradedPlugins: [] },
    { plugins: [{ id: 'india-bhavcopy' }], degradedPlugins: ['india-bhavcopy'] },
  ])('leaves windows, commands, providers and listeners absent without an available backend', async (capabilities) => {
    desktop.getRuntimeCapabilities.mockResolvedValue(capabilities);
    const host = new PluginHost([indiaBhavcopyPlugin]);

    expect(await host.startPlugin('india-bhavcopy')).toBe(false);
    expect(host.isPluginActive('india-bhavcopy')).toBe(false);

    expect(host.listRegisteredWindows()).toEqual([]);
    expect(host.listRegisteredPanels()).toEqual([]);
    expect(host.listCommandPaletteItems()).toEqual([]);
    expect(host.listWatchlistProviders()).toEqual([]);
    expect(host.dispatchMenuCommand('menu:openBhavcopyWindow')).toBe(false);
    await expect(loadWatchlistImportService()).rejects.toThrow('The plugin for imported watchlists is not running');
    expect(desktop.onDownloadProgress).not.toHaveBeenCalled();
    expect(desktop.onDownloadResult).not.toHaveBeenCalled();
  });

  it('withdraws contributions when a running backend degrades', async () => {
    desktop.getRuntimeCapabilities.mockResolvedValue({
      plugins: [{ id: 'india-bhavcopy' }], degradedPlugins: [],
    });
    desktop.onDownloadProgress.mockReturnValue(vi.fn());
    desktop.onDownloadResult.mockReturnValue(vi.fn());
    const host = new PluginHost([indiaBhavcopyPlugin]);
    expect(await host.startPlugin('india-bhavcopy')).toBe(true);
    expect(await loadWatchlistImportService()).toMatchObject({ runImport: expect.any(Function), runUpdate: expect.any(Function) });
    host.markBackendUnavailable('india-bhavcopy');
    await expect(loadWatchlistImportService()).rejects.toThrow('The plugin for imported watchlists is not running');
    expect(host.getRuntimeInfo('india-bhavcopy')?.state).toBe('error');
    expect(host.listWatchlistProviders()).toEqual([]);
    expect(host.dispatchMenuCommand('menu:openBhavcopyWindow')).toBe(false);
    expect(await host.startPlugin('india-bhavcopy')).toBe(false);
  });

  it('routes menu events and disposes the bundle registrations and listeners on stop', async () => {
    desktop.getRuntimeCapabilities.mockResolvedValue({
      plugins: [{ id: 'india-bhavcopy' }], degradedPlugins: [],
    });
    const disconnectProgress = vi.fn();
    const disconnectResult = vi.fn();
    desktop.onDownloadProgress.mockReturnValue(disconnectProgress);
    desktop.onDownloadResult.mockReturnValue(disconnectResult);
    const host = new PluginHost([indiaBhavcopyPlugin]);

    expect(await host.startPlugin('india-bhavcopy')).toBe(true);
    expect(host.listRegisteredWindows()).toHaveLength(2);
    expect(host.listRegisteredPanels()).toEqual([
      expect.objectContaining({ id: 'reviewed-nifty-history', location: 'import-review' }),
    ]);
    expect(host.listCommandPaletteItems()).toHaveLength(2);
    expect(host.listWatchlistProviders()).toHaveLength(6);
    expect(await loadWatchlistImportService()).toMatchObject({ runImport: expect.any(Function), runUpdate: expect.any(Function) });
    expect(host.dispatchMenuCommand('menu:openBhavcopyWindow')).toBe(true);
    expect(host.dispatchMenuCommand('menu:openBhavcopyWindow')).toBe(true);
    expect(host.dispatchMenuCommand('menu:openOfficialWatchlistImport')).toBe(true);
    expect(useUiStore.getState().pluginWindows).toMatchObject({
      'bhavcopy-download': { open: true, openRequestCount: 2 },
      'official-watchlist-import': { open: true, payload: 'nse-sectors' },
    });

    await host.stopPlugin('india-bhavcopy');

    expect(disconnectProgress).toHaveBeenCalledOnce();
    expect(disconnectResult).toHaveBeenCalledOnce();
    await expect(loadWatchlistImportService()).rejects.toThrow('The plugin for imported watchlists is not running');
    expect(host.listRegisteredWindows()).toEqual([]);
    expect(host.listRegisteredPanels()).toEqual([]);
    expect(host.listWatchlistProviders()).toEqual([]);
    expect(host.dispatchMenuCommand('menu:openBhavcopyWindow')).toBe(false);
    expect(useUiStore.getState().pluginWindows).toMatchObject({
      'bhavcopy-download': { open: false },
      'official-watchlist-import': { open: false },
    });
  });
});
