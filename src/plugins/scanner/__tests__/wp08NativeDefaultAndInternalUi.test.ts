import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_SCAN_CONTRACT_VERSION,
  NATIVE_SCAN_SCHEMA_VERSION,
  NATIVE_SUPPORTED_PATTERN_IDS,
  createNativeScannerCapabilitiesV1,
} from '@/features/scanner/nativeScanContract';
import { readNativeScannerCapabilities } from '@/platform/nativeScannerBridge';
import { describeNativeCapability } from '@/plugins/scanner/nativeScannerRun';
import { RESERVED_INTERNAL_PLUGIN_IDS } from '@/plugins/registry';
import { GANN_PRICE_TIME_PLUGIN_ID } from '@/plugins/analysis/gannPriceTime/gannPlugin';
import { CORE_EOD_SCANNER_PLUGIN_ID } from '@/plugins/scanner/scannerPlugin';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/platform/tauriDesktop', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/platform/tauriDesktop')>(),
  getTauriCore: async () => ({ invoke }),
}));

const source = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8');

afterEach(() => {
  vi.clearAllMocks();
});

describe('WP-08 native default migration and internal Scanner/Gann UI decoupling', () => {
  it('propagates defaultEnabled: true only when Rust advertises a valid contract and workers', async () => {
    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      defaultEnabled: true,
      workerCount: 4,
      supportedPatternIds: [...NATIVE_SUPPORTED_PATTERN_IDS],
      maxRules: 120,
      maxLookbackBars: 5000,
    });
    const caps = await readNativeScannerCapabilities();
    expect(caps.defaultEnabled).toBe(true);
    expect(caps.workerCount).toBe(4);
    expect(caps.maxLimits.maxRules).toBe(120);

    // Older shell omitting defaultEnabled or reporting 0 workers must fail closed to false.
    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      workerCount: 4,
      supportedPatternIds: [...NATIVE_SUPPORTED_PATTERN_IDS],
    });
    expect((await readNativeScannerCapabilities()).defaultEnabled).toBe(false);

    invoke.mockResolvedValueOnce({
      contractVersion: NATIVE_SCAN_CONTRACT_VERSION,
      schemaVersion: NATIVE_SCAN_SCHEMA_VERSION,
      defaultEnabled: true,
      workerCount: 0,
      supportedPatternIds: [],
    });
    expect((await readNativeScannerCapabilities()).defaultEnabled).toBe(false);

    // Offline/unavailable factory remains false.
    expect(createNativeScannerCapabilitiesV1(0).defaultEnabled).toBe(false);
  });

  it('defaults ScannerWindow to native backend with manual toggle and no Core Scanner plugin disable block', () => {
    const scannerWindow = source('src/components/ScannerWindow.tsx');
    expect(scannerWindow).toContain('const [nativeScannerEnabled, setNativeScannerEnabled] = useState(true);');
    expect(scannerWindow).toContain('Use native (Rust) backend');
    expect(scannerWindow).not.toContain('Core EOD Scanner plugin is disabled in Settings.');
    expect(describeNativeCapability()).toContain('on by default; automatic TypeScript fallback');
  });

  it('decouples Core EOD Scanner and Gann Price-Time from Settings -> Plugins while preserving internal IDs', () => {
    expect(RESERVED_INTERNAL_PLUGIN_IDS.has(CORE_EOD_SCANNER_PLUGIN_ID)).toBe(true);
    expect(RESERVED_INTERNAL_PLUGIN_IDS.has(GANN_PRICE_TIME_PLUGIN_ID)).toBe(true);

    const settingsDialog = source('src/components/SettingsDialog.tsx');
    expect(settingsDialog).toContain('INTERNAL_NON_PLUGIN_IDS');
    expect(settingsDialog).toContain('!INTERNAL_NON_PLUGIN_IDS.has(plugin.manifest.id)');
    expect(settingsDialog).toContain('Built-In Analysis Features');
    expect(settingsDialog).toContain('Gann Price-Time Analysis Overlay');
    expect(settingsDialog).toContain('handlePluginToggle(GANN_PRICE_TIME_PLUGIN_ID');
    expect(settingsDialog).toContain('Incompatible external package:');
  });
});
