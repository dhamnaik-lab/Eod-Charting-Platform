import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDesktopApi } from '@/platform';
import {
  getBuiltInScannerIdSet,
  isExternalPluginScannerId,
  listApplicationScannerDefinitions,
} from '@/features/scanner/catalog';
import {
  discoverAndLoadExternalPlugins,
  evaluateExternalPluginCompatibility,
} from '@/plugins/pluginLoader';
import { PluginHost } from '@/plugins/pluginHost';
import {
  EXTERNAL_PLUGIN_EXECUTION_OWNER,
  PLUGIN_HOST_VERSION,
  pluginHost,
} from '@/plugins/registry';
import {
  canRunAlertScanNatively,
  canRunNatively,
  describeNativeUnsupportedScanners,
  runNativeOrTypeScriptScannerBatch,
} from '@/plugins/scanner/nativeScannerRun';
import { ACTIVE_CUSTOM_SIGNAL_SCANNER_ID } from '@/plugins/scanner/signalScanners';
import type { EodPlugin } from '@/plugins/types';
import type { ExternalPluginPackageDescriptor } from '@/types/desktop';

vi.mock('@/platform', () => ({ getDesktopApi: vi.fn() }));

const EXTERNAL_TEST_PLUGIN_ID = 'external.wp06-test-scanner';

afterEach(async () => {
  await pluginHost.unregister(EXTERNAL_TEST_PLUGIN_ID);
  await pluginHost.unregister('external.wp06-incompatible');
  vi.clearAllMocks();
});

describe('WP-06 external plugin execution boundary (NS-R6)', () => {
  it('validates external manifest compatibility and enforces metadata-only execution owner', () => {
    const valid = evaluateExternalPluginCompatibility({
      id: 'external.custom-scan',
      name: 'Custom External Scan',
      version: '1.0.0',
      minHostVersion: PLUGIN_HOST_VERSION,
      pluginType: 'scanner',
      entry: 'main.js',
      permissions: ['scanner:register', 'data:read'],
    });
    expect(valid.compatible).toBe(true);
    expect(valid.executionAllowed).toBe(false);
    expect(valid.executionOwner).toBe(EXTERNAL_PLUGIN_EXECUTION_OWNER);
    expect(valid.issues).toEqual([]);

    const futureHost = evaluateExternalPluginCompatibility({
      id: 'external.future-host',
      name: 'Future Plugin',
      version: '1.0.0',
      minHostVersion: '9.0.0',
      pluginType: 'scanner',
      entry: 'main.js',
      permissions: ['scanner:register'],
    });
    expect(futureHost.compatible).toBe(false);
    expect(futureHost.issues.some((issue) => issue.includes('Requires host version >= 9.0.0'))).toBe(true);

    const reservedCollision = evaluateExternalPluginCompatibility({
      id: 'gann-price-time',
      name: 'Spoofed Gann',
      version: '1.0.0',
      pluginType: 'indicator',
      entry: 'main.js',
      permissions: ['chart:draw'],
    });
    expect(reservedCollision.compatible).toBe(false);
    expect(reservedCollision.issues.some((issue) => issue.includes('reserved internal plugin'))).toBe(true);

    const invalidFields = evaluateExternalPluginCompatibility({
      id: 'external.invalid-fields',
      name: 'Invalid',
      version: '1.0.0',
      minHostVersion: 'not-semver',
      pluginType: 'shell',
      entry: '../escape.js',
      permissions: ['fs:write'],
    });
    expect(invalidFields.compatible).toBe(false);
    expect(invalidFields.issues).toHaveLength(4);
  });

  it('registers incompatible discovered packages as inert error metadata with no executable lifecycle', async () => {
    const incompatible: ExternalPluginPackageDescriptor = {
      id: 'external.wp06-incompatible',
      name: 'Incompatible Scanner',
      version: '1.0.0',
      minHostVersion: '5.0.0',
      pluginType: 'scanner',
      description: 'Requires newer host',
      entry: 'main.js',
      capabilities: ['scanner:register'],
      permissions: ['scanner:register'],
      folderPath: 'synthetic-profile/plugins/external.wp06-incompatible',
    };
    const api = {
      listExternalPlugins: vi.fn(async () => [incompatible]),
      readExternalPluginModule: vi.fn(),
    };
    vi.mocked(getDesktopApi).mockReturnValue(api as unknown as ReturnType<typeof getDesktopApi>);

    const loaded = await discoverAndLoadExternalPlugins({ [incompatible.id]: true });
    expect(loaded).toHaveLength(0);
    expect(api.readExternalPluginModule).not.toHaveBeenCalled();

    const registered = pluginHost.getPlugin(incompatible.id);
    expect(registered?.manifest.status).toBe('error');
    expect(registered?.externalLoadingSupported).toBe(false);
    expect(registered?.lifecycle).toBeUndefined();
    expect(registered?.instance).toBeUndefined();
    expect(pluginHost.isPluginActive(incompatible.id)).toBe(false);
    expect(pluginHost.getRuntimeInfo(incompatible.id)?.lastError).toContain('Requires host version >= 5.0.0');
    expect(await pluginHost.startPlugin(incompatible.id)).toBe(false);
  });

  it('blocks external scanner registrations that collide with built-in native scanner IDs or lack permission', async () => {
    const host = new PluginHost();
    host.addReservedScannerIds(getBuiltInScannerIdSet());

    for (const reservedId of [
      'gap_up',
      'top_gainers',
      'chart_breakaway_gap',
      'signal_golden_cross',
      ACTIVE_CUSTOM_SIGNAL_SCANNER_ID,
    ]) {
      let thrownMessage = '';
      host.register({
        manifest: {
          id: `external.collision-${reservedId}`,
          name: 'Collision Fixture',
          version: '1.0.0',
          type: 'scanner',
          status: 'external',
          description: 'Collision check',
          capabilities: ['scanner:register'],
          permissions: ['scanner:register'],
        },
        externalLoadingSupported: false,
        defaultEnabled: false,
        instance: {
          onload(ctx) {
            try {
              ctx.registerScanner({
                id: reservedId,
                name: 'Shadow Built-In',
                evaluate: () => ({ matched: true }),
              });
            } catch (error) {
              thrownMessage = error instanceof Error ? error.message : String(error);
              throw error;
            }
          },
        },
      });
      expect(await host.startPlugin(`external.collision-${reservedId}`)).toBe(false);
      expect(thrownMessage).toContain('conflicts with a reserved built-in scanner');
      expect(host.getRuntimeInfo(`external.collision-${reservedId}`)?.lastError).toContain(
        'conflicts with a reserved built-in scanner',
      );
      expect(host.listRegisteredScanners()).toHaveLength(0);
    }

    host.register({
      manifest: {
        id: 'external.missing-permission',
        name: 'No Scanner Permission',
        version: '1.0.0',
        type: 'indicator',
        status: 'external',
        description: 'Indicator only',
        capabilities: ['indicator:register'],
        permissions: ['indicator:register'],
      },
      externalLoadingSupported: false,
      defaultEnabled: false,
      instance: {
        onload(ctx) {
          ctx.registerScanner({
            id: 'ext_unauthorized_scanner',
            name: 'Unauthorized',
            evaluate: () => ({ matched: true }),
          });
        },
      },
    });
    expect(await host.startPlugin('external.missing-permission')).toBe(false);
    expect(host.getRuntimeInfo('external.missing-permission')?.lastError).toContain('scanner:register');
    expect(host.listRegisteredScanners()).toHaveLength(0);
  });

  it('keeps external plugin scanners on whole-run TypeScript fallback and never invokes native Rust scan', async () => {
    const instance: EodPlugin = {
      onload(ctx) {
        ctx.registerScanner({
          id: 'custom_vendor_momentum',
          name: 'Custom Vendor Momentum',
          categoryName: 'External Plugins',
          evaluate: () => ({ matched: true, direction: 'bullish' }),
        });
      },
    };
    pluginHost.register({
      manifest: {
        id: EXTERNAL_TEST_PLUGIN_ID,
        name: 'WP-06 In-Memory External Scanner Fixture',
        version: '1.0.0',
        type: 'scanner',
        status: 'external',
        description: 'Simulates a future isolated plugin scanner',
        capabilities: ['scanner:register'],
        permissions: ['scanner:register'],
      },
      externalLoadingSupported: false,
      defaultEnabled: false,
      instance,
    });
    expect(await pluginHost.startPlugin(EXTERNAL_TEST_PLUGIN_ID)).toBe(true);
    expect(listApplicationScannerDefinitions().some((d) => d.id === 'custom_vendor_momentum')).toBe(true);

    expect(isExternalPluginScannerId('custom_vendor_momentum')).toBe(true);
    expect(isExternalPluginScannerId('external:unregistered_rule')).toBe(true);
    expect(isExternalPluginScannerId('gap_up')).toBe(false);

    // Solo and mixed selections stay off the native path for both Run Scan and Alert Scan.
    expect(canRunNatively(['custom_vendor_momentum'], undefined, false, 120)).toBe(false);
    expect(canRunNatively(['gap_up', 'custom_vendor_momentum'], undefined, false, 120)).toBe(false);
    expect(canRunAlertScanNatively(['custom_vendor_momentum'], [], 120)).toBe(false);
    expect(canRunAlertScanNatively(['gap_up', 'custom_vendor_momentum'], [], 120)).toBe(false);

    const notice = describeNativeUnsupportedScanners(['gap_up', 'custom_vendor_momentum'], false, 120);
    expect(notice).toContain('External plugin scanner(s)');
    expect(notice).toContain('custom_vendor_momentum');
    expect(notice).toContain('never execute in the native Rust scanner');

    const startMock = vi.fn();
    const runTypeScript = vi.fn(async () => ({
      results: [],
      alertTriggers: [],
      errors: [],
      scannedSymbols: 1,
      cancelled: false,
    }));

    const outcome = await runNativeOrTypeScriptScannerBatch(
      {
        targets: [{ exchange: 'NSE', symbol: 'TCS', name: 'TCS' }],
        scannerIds: ['gap_up', 'custom_vendor_momentum'],
        lookbackBars: 120,
        evaluateHistory: false,
        toDate: null,
        alertRules: [],
      },
      {
        runTypeScript,
        start: startMock,
      },
    );

    expect(outcome.backend).toBe('typescript-fallback');
    expect(outcome.fallbackReason).toContain('External plugin scanner(s)');
    expect(startMock).not.toHaveBeenCalled();
    expect(runTypeScript).toHaveBeenCalledTimes(1);
  });
});
