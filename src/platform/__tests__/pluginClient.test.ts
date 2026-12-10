import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EodDataResult, RuntimeCapabilitiesV1 } from '../types';

const invokeMock = vi.fn();
const listenMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: listenMock,
}));

import { getDesktopApi } from '../desktop';
import {
  clearRuntimeCapabilitiesCache,
  getCachedRuntimeCapabilities,
  getPluginEventChannel,
  getRuntimeCapabilities,
  invokePluginCommand,
  isPluginActionMutating,
  onPluginEvent,
  refreshRuntimeCapabilities,
} from '../pluginClient';
import { invalidateTauriEodDataCache } from '../tauriDesktop';

const SAMPLE_CAPABILITIES: RuntimeCapabilitiesV1 = {
  hostApiVersion: '1.0',
  buildProfile: 'debug',
  dataMode: 'portable',
  plugins: [
    {
      id: 'nse-feed',
      name: 'NSE Feed Plugin',
      version: '1.0.0',
      hostApi: '1.0',
      menus: [
        {
          parent: 'file',
          id: 'open_nse_feed',
          label: 'Download NSE Feed',
          commandEvent: 'menu:openNseFeed',
        },
      ],
      managedDbDirs: ['nse_recovery'],
      protectedSettings: ['plugin.nse-feed.url'],
      mutatingActions: ['ingest_daily'],
    },
  ],
  degradedPlugins: [],
};

const SAMPLE_EOD_RESPONSE: EodDataResult = {
  requestedSymbol: 'INFY',
  requestedExchange: 'NSE',
  adjusted: false,
  includeDividendAdjustments: false,
  includeRightsAdjustments: false,
  instrument: null,
  bars: [],
  events: [],
};

function setTauriWindow(): () => void {
  const globalObj = globalThis as { window?: unknown };
  const previousWindow = globalObj.window;
  globalObj.window = { __TAURI_INTERNALS__: {} };
  return () => {
    if (previousWindow === undefined) {
      delete globalObj.window;
    } else {
      globalObj.window = previousWindow;
    }
  };
}

describe('pluginClient (Phase 1-C)', () => {
  let restoreWindow: (() => void) | null = null;

  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    clearRuntimeCapabilitiesCache();
    invalidateTauriEodDataCache();
    restoreWindow = setTauriWindow();
  });

  afterEach(() => {
    restoreWindow?.();
    restoreWindow = null;
  });

  it('caches getRuntimeCapabilities(), deduplicates concurrent calls, and supports force refresh', async () => {
    let resolveFirst!: (value: RuntimeCapabilitiesV1) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise<RuntimeCapabilitiesV1>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const p1 = getRuntimeCapabilities();
    const p2 = getRuntimeCapabilities();
    resolveFirst(SAMPLE_CAPABILITIES);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual(SAMPLE_CAPABILITIES);
    expect(r2).toEqual(SAMPLE_CAPABILITIES);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('get_runtime_capabilities');
    expect(getCachedRuntimeCapabilities()).toEqual(SAMPLE_CAPABILITIES);
    expect(isPluginActionMutating('nse-feed', 'ingest_daily')).toBe(true);
    expect(isPluginActionMutating('nse-feed', 'read_status')).toBe(false);

    // Cached read avoids another IPC call.
    const r3 = await getRuntimeCapabilities();
    expect(r3).toEqual(SAMPLE_CAPABILITIES);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // Explicit refresh bypasses the cache.
    const updatedCaps: RuntimeCapabilitiesV1 = {
      ...SAMPLE_CAPABILITIES,
      degradedPlugins: ['nse-feed'],
    };
    invokeMock.mockResolvedValueOnce(updatedCaps);
    const refreshed = await refreshRuntimeCapabilities();
    expect(refreshed.degradedPlugins).toEqual(['nse-feed']);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it('forwards plugin_command payloads and rejects empty pluginId or action', async () => {
    invokeMock.mockResolvedValueOnce({ status: 'ok', rows: 12 });

    const reply = await invokePluginCommand<{ status: string; rows: number }>(
      'nse-feed',
      'read_status',
      { exchange: 'NSE' },
    );
    expect(reply).toEqual({ status: 'ok', rows: 12 });
    expect(invokeMock).toHaveBeenCalledWith('plugin_command', {
      input: {
        pluginId: 'nse-feed',
        action: 'read_status',
        payload: { exchange: 'NSE' },
      },
    });

    // Omitted payload serializes cleanly as null.
    invokeMock.mockResolvedValueOnce({ pong: true });
    await invokePluginCommand('nse-feed', 'ping');
    expect(invokeMock).toHaveBeenLastCalledWith('plugin_command', {
      input: {
        pluginId: 'nse-feed',
        action: 'ping',
        payload: null,
      },
    });

    await expect(invokePluginCommand('  ', 'ping')).rejects.toThrow('pluginId is required');
    await expect(invokePluginCommand('nse-feed', '  ')).rejects.toThrow('action is required');
  });

  it('invalidates the EOD cache for manifest-declared mutating actions and explicit mutatesPrices, but not non-mutating actions', async () => {
    const api = getDesktopApi();
    expect(api).not.toBeNull();

    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_runtime_capabilities') {
        return SAMPLE_CAPABILITIES;
      }
      if (command === 'get_eod_data_binary') {
        return SAMPLE_EOD_RESPONSE;
      }
      if (command === 'plugin_command') {
        return { ok: true };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await getRuntimeCapabilities();

    const eodRequest = {
      databasePath: '/db/test',
      symbol: 'INFY',
      exchange: 'NSE',
      adjusted: false,
    };

    // Prime EOD cache; second call is served from cache.
    await api!.getEodData(eodRequest);
    await api!.getEodData(eodRequest);
    const eodCalls = () =>
      invokeMock.mock.calls.filter(([cmd]) => cmd === 'get_eod_data_binary').length;
    expect(eodCalls()).toBe(1);

    // Non-mutating plugin action preserves the EOD cache.
    await invokePluginCommand('nse-feed', 'read_status', { check: true });
    await api!.getEodData(eodRequest);
    expect(eodCalls()).toBe(1);

    // Manifest-declared mutating action invalidates the EOD cache automatically.
    await invokePluginCommand('nse-feed', 'ingest_daily', { date: '2026-12-10' });
    await api!.getEodData(eodRequest);
    expect(eodCalls()).toBe(2);

    // Explicit opts.mutatesPrices invalidates even for an action not listed in manifest.
    await invokePluginCommand('nse-feed', 'custom_repair', {}, { mutatesPrices: true });
    await api!.getEodData(eodRequest);
    expect(eodCalls()).toBe(3);

    // Failed mutating command must NOT invalidate the EOD cache.
    invokeMock.mockImplementationOnce(async () => {
      throw new Error('PLUGIN_INTERNAL_ERROR: write failed');
    });
    await expect(
      invokePluginCommand('nse-feed', 'ingest_daily', { date: '2026-12-11' }),
    ).rejects.toThrow('write failed');
    await api!.getEodData(eodRequest);
    expect(eodCalls()).toBe(3);
  });

  it('subscribes to plugin:event:<pluginId>, filters by eventName, and cleans up listeners', async () => {
    expect(getPluginEventChannel('nse-feed')).toBe('plugin:event:nse-feed');

    let capturedCallback: ((event: { payload: unknown }) => void) | null = null;
    const unlistenSpy = vi.fn();
    listenMock.mockImplementationOnce(
      async (_channel: string, cb: (event: { payload: unknown }) => void) => {
        capturedCallback = cb;
        return unlistenSpy;
      },
    );

    const received: Array<{ percent: number }> = [];
    const unsubscribe = onPluginEvent<{ percent: number }>('nse-feed', 'progress', (payload) => {
      received.push(payload);
    });

    await vi.waitFor(() => {
      expect(listenMock).toHaveBeenCalledWith('plugin:event:nse-feed', expect.any(Function));
    });

    capturedCallback?.({ payload: { eventName: 'otherEvent', payload: { percent: 10 } } });
    capturedCallback?.({ payload: { eventName: 'progress', payload: { percent: 75 } } });
    expect(received).toEqual([{ percent: 75 }]);

    unsubscribe();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);

    // Subsequent events after unsubscribe are ignored even if emitted late.
    capturedCallback?.({ payload: { eventName: 'progress', payload: { percent: 100 } } });
    expect(received).toEqual([{ percent: 75 }]);

    // Early unsubscribe before listen() resolves still calls returned unlisten().
    let resolveLateListen!: (fn: () => void) => void;
    const lateUnlisten = vi.fn();
    listenMock.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveLateListen = resolve;
        }),
    );

    const earlyUnsubscribe = onPluginEvent('nse-feed', 'done', () => {});
    earlyUnsubscribe();
    resolveLateListen(lateUnlisten);

    await vi.waitFor(() => {
      expect(lateUnlisten).toHaveBeenCalledTimes(1);
    });
  });
});
