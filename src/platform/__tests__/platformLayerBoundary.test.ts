import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as platformContract from '@/platform/nativeScanContract';
import * as featureContract from '@/features/scanner/nativeScanContract';
import * as featureCustomSignals from '@/features/scanner/nativeCustomSignals';

const PLATFORM_DIR = resolve(process.cwd(), 'src/platform');

describe('P0-D platform layer boundary', () => {
  it('keeps production src/platform modules free of upward feature, plugin, and component imports', () => {
    const productionFiles = readdirSync(PLATFORM_DIR).filter(
      (name) => (name.endsWith('.ts') || name.endsWith('.tsx')) && !name.endsWith('.test.ts') && !name.endsWith('.test.tsx'),
    );

    expect(productionFiles.length).toBeGreaterThan(0);

    const forbiddenStatic = /\bfrom\s+['"]@\/(?:features|plugins|components)\//;
    const forbiddenDynamic = /\bimport\s*\(\s*['"]@\/(?:features|plugins|components)\//;

    for (const file of productionFiles) {
      const source = readFileSync(resolve(PLATFORM_DIR, file), 'utf8');
      expect(source, `${file} must not import from features/plugins/components`).not.toMatch(forbiddenStatic);
      expect(source, `${file} must not dynamically import from features/plugins/components`).not.toMatch(forbiddenDynamic);
    }
  });

  it('keeps src/platform/nativeScanContract.ts dependency-free', () => {
    const source = readFileSync(resolve(PLATFORM_DIR, 'nativeScanContract.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s+/m);
  });

  it('preserves compatibility re-exports from features/scanner contracts', () => {
    expect(featureContract.NATIVE_SCAN_CONTRACT_VERSION).toBe(platformContract.NATIVE_SCAN_CONTRACT_VERSION);
    expect(featureContract.NATIVE_SCAN_LIMITS).toBe(platformContract.NATIVE_SCAN_LIMITS);
    expect(featureContract.createNativeScannerCapabilitiesV1).toBe(platformContract.createNativeScannerCapabilitiesV1);
    expect(featureContract.validateNativeScanRequestV1).toBe(platformContract.validateNativeScanRequestV1);
    expect(featureCustomSignals.NATIVE_CUSTOM_SIGNAL_LIMITS).toBe(platformContract.NATIVE_CUSTOM_SIGNAL_LIMITS);
    expect(featureCustomSignals.isNativeCustomSignalCapability).toBe(platformContract.isNativeCustomSignalCapability);
  });
});
