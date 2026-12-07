import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import { pluginHost } from '@/plugins/hostRuntime';
import { candlestickScannerDefinitions } from '@/plugins/scanner/candlestickScanners';
import { coreOhlcvScannerDefinitions } from '@/plugins/scanner/coreOhlcvScanners';
import { dailyMarketScannerDefinitions } from '@/plugins/scanner/dailyMarketScanners';
import { signalScannerDefinitions } from '@/plugins/scanner/signalScanners';
import { listExternalScannerDefinitions } from '@/plugins/scanner/scannerPlugin';
import type { ScannerDefinition } from './types';

export function listBuiltInScannerDefinitions(): ScannerDefinition[] {
  return [
    ...dailyMarketScannerDefinitions,
    ...coreOhlcvScannerDefinitions,
    ...chartPatternScannerDefinitions,
    ...candlestickScannerDefinitions,
    ...signalScannerDefinitions,
  ];
}

const builtInScannerIds: ReadonlySet<string> = new Set(
  listBuiltInScannerDefinitions().map((definition) => definition.id),
);

pluginHost.addReservedScannerIds(builtInScannerIds);

export function getBuiltInScannerIdSet(): ReadonlySet<string> {
  return builtInScannerIds;
}

export function isReservedExternalPluginScannerIdPrefix(scannerId: string): boolean {
  const lower = scannerId.trim().toLowerCase();
  return (
    lower.startsWith('external:') ||
    lower.startsWith('external.') ||
    lower.startsWith('ext:') ||
    lower.startsWith('ext_') ||
    lower.startsWith('ext.') ||
    lower.startsWith('plugin:') ||
    lower.startsWith('plugin.')
  );
}

/**
 * WP-06 (NS-R6): identifies scanner IDs owned by the external plugin boundary.
 * External scanners are never built-in and never eligible for the native Rust scanner.
 */
export function isExternalPluginScannerId(scannerId: string): boolean {
  if (builtInScannerIds.has(scannerId)) return false;
  if (isReservedExternalPluginScannerIdPrefix(scannerId)) return true;
  return listExternalScannerDefinitions().some((definition) => definition.id === scannerId);
}

// The app owns native chart patterns, independent of plugin registration.
export function listApplicationScannerDefinitions(): ScannerDefinition[] {
  return [
    ...listBuiltInScannerDefinitions(),
    ...listExternalScannerDefinitions(),
  ];
}

const nativeChartPatternIds = new Set([
  ...chartPatternScannerDefinitions.map((definition) => definition.id),
  ...candlestickScannerDefinitions.map((definition) => definition.id),
]);

export function requiresCoreScannerPlugin(scannerIds: readonly string[]): boolean {
  return scannerIds.some((id) => !nativeChartPatternIds.has(id));
}
