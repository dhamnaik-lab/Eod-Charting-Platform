import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, chartPatternScannerHandlers } from '@/features/chartPatterns';
import { listApplicationScannerDefinitions } from '@/features/scanner/catalog';
import { listCoreScannerDefinitions } from '@/plugins/scanner/scannerPlugin';

const nativeIds = chartPatternScannerDefinitions.map((definition) => definition.id);

describe('native chart pattern integration', () => {
  it('preserves the 54 detector IDs and registered handler coverage', () => {
    expect(nativeIds).toHaveLength(61);
    expect(new Set(nativeIds).size).toBe(61);
    expect(Object.keys(chartPatternScannerHandlers).sort()).toEqual([...nativeIds].sort());
  });

  it('registers patterns in the application catalog, not among the core scanners', () => {
    const ids = listApplicationScannerDefinitions().map((definition) => definition.id);
    expect(ids.filter((id) => nativeIds.includes(id))).toEqual(nativeIds);
    expect(listCoreScannerDefinitions().some((definition) => nativeIds.includes(definition.id))).toBe(false);
  });
});
